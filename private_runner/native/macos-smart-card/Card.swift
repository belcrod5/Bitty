import CommonCrypto
import CryptoKit
import CryptoTokenKit
import Foundation
import Security

typealias DeviceKey = SecureEnclave.P256.Signing.PrivateKey

enum Card {
    static let classID = "com.bitty.SmartCard.Token"
    static let instanceID = "local"
    static let name = "Bitty Smart Card"
    static let keyID = "signing"
    static let certID = "certificate"
    static let sign = NSNumber(value: TKTokenOperation.signData.rawValue)
    static let digits = 12...16

    static func unpaired(_ hash: String, in output: String) -> Bool {
        guard hash.utf8.count == 40, hash.allSatisfy(\.isHexDigit) else { return false }
        for line in output.split(separator: "\n") {
            guard let prefix = ["Hash: ", "Hash (legacy): "].first(where: { line.hasPrefix($0) })
            else { return false }
            let identifier = line.dropFirst(prefix.count)
            guard identifier.utf8.count == 40, identifier.allSatisfy(\.isHexDigit),
                  identifier.uppercased() != hash.uppercased() else { return false }
        }
        return true
    }

    static func valid(_ pin: String) -> Bool {
        digits.contains(pin.utf8.count) && pin.utf8.allSatisfy { (48...57).contains($0) }
    }

    // Only an authenticated, encrypted Secure Enclave key reference goes into
    // the token configuration. Each certificate contains a fresh public key.
    static func wrappingKey(pin: String, certificate: Data) throws -> SymmetricKey {
        guard valid(pin) else { throw TKError(.authenticationFailed) }
        let salt = Array(SHA256.hash(data: certificate))
        var bytes = [UInt8](repeating: 0, count: 32)
        defer { bytes.withUnsafeMutableBytes { _ = memset_s($0.baseAddress!, $0.count, 0, $0.count) } }
        guard CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2), pin, pin.utf8.count,
                                   salt, salt.count, CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
                                   600_000, &bytes, 32) == kCCSuccess
        else { throw TKError(.authenticationFailed) }
        return SymmetricKey(data: bytes)
    }

    static func open(_ sealed: Data, certificate: Data, pin: String) throws -> DeviceKey {
        guard SecureEnclave.isAvailable,
              let cert = SecCertificateCreateWithData(nil, certificate as CFData),
              let start = SecCertificateCopyNotValidBeforeDate(cert),
              let end = SecCertificateCopyNotValidAfterDate(cert),
              (start as Date) <= Date(), Date() < (end as Date),
              let expected = SecCertificateCopyKey(cert),
              let point = SecKeyCopyExternalRepresentation(expected, nil)
        else { throw TKError(.authenticationFailed) }
        var handle = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed),
                                      using: wrappingKey(pin: pin, certificate: certificate),
                                      authenticating: certificate)
        defer { handle.resetBytes(in: handle.indices) }
        let key = try DeviceKey(dataRepresentation: handle)
        guard key.publicKey.x963Representation == point as Data else { throw TKError(.authenticationFailed) }
        return key
    }

    static func identity(_ config: TKToken.Configuration) -> (certificate: Data, hash: Data)? {
        guard config.instanceID == instanceID, config.keychainItems.count == 2,
              config.configurationData?.isEmpty == false,
              let cert = try? config.certificate(for: certID),
              let key = try? config.key(for: keyID),
              key.canSign, key.isSuitableForLogin, !key.canDecrypt, !key.canPerformKeyExchange,
              key.constraints?[sign] as? String == "PIN",
              let hash = key.publicKeyHash, hash.count == 20,
              let leaf = SecCertificateCreateWithData(nil, cert.data as CFData),
              TKTokenKeychainKey(certificate: leaf, objectID: keyID)?.publicKeyHash == hash
        else { return nil }
        return (cert.data, hash)
    }
}

// CryptoTokenKit passes already-hashed data. The Digest overload of
// signature(for:) avoids hashing the digest again.
struct CardDigest<D: Digest>: Digest {
    private let bytes: Data
    static var byteCount: Int { D.byteCount }

    init(_ bytes: Data) throws {
        guard bytes.count == D.byteCount else { throw TKError(.badParameter) }
        self.bytes = bytes
    }

    func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
        try bytes.withUnsafeBytes(body)
    }
}
