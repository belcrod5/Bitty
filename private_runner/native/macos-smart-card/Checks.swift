import CryptoKit
import CryptoTokenKit
import Foundation
import Security

@main
enum Checks {
    static func main() throws {
        // Disposable in-memory test key. No Secure Enclave or token registration.
        let key = P256.Signing.PrivateKey()
        let der = try certificate(publicKey: key.publicKey) { try key.signature(for: $0) }
        guard let cert = SecCertificateCreateWithData(nil, der as CFData),
              SecCertificateCopySubjectSummary(cert) as String? == Card.name,
              let publicKey = SecCertificateCopyKey(cert),
              let point = SecKeyCopyExternalRepresentation(publicKey, nil),
              point as Data == key.publicKey.x963Representation,
              let signer = TKTokenKeychainKey(certificate: cert, objectID: Card.keyID),
              signer.publicKeyHash?.count == 20
        else { fatalError("Bad X.509 identity") }

        let input = Data("signature test".utf8)
        let sha256 = SHA256.hash(data: input)
        let sha512 = SHA512.hash(data: input)
        let first = try key.signature(for: CardDigest<SHA256.Digest>(Data(sha256)))
        let second = try key.signature(for: CardDigest<SHA512.Digest>(Data(sha512)))
        precondition(key.publicKey.isValidSignature(first, for: sha256))
        precondition(key.publicKey.isValidSignature(second, for: sha512))
        precondition((try? CardDigest<SHA512.Digest>(Data(sha256))) == nil)

        let pin = "0" + String(Int.random(in: 10_000...99_999))
        precondition(!Card.valid(String(pin.dropLast())) && Card.valid(pin))
        precondition(!Card.valid(pin + "a") && !Card.valid("１２３４５６"))
        precondition(Card.valid(pin + pin) && Card.valid(pin + pin + "1234") && !Card.valid(pin + pin + "12345"))
        let secret = try Card.wrappingKey(pin: pin, certificate: der)
        let sealed = try AES.GCM.seal(input, using: secret, authenticating: der)
        let result = try AES.GCM.open(sealed, using: Card.wrappingKey(pin: pin, certificate: der),
                                      authenticating: der)
        precondition(result == input)
        let wrong = String(pin.dropLast()) + (pin.last == "0" ? "1" : "0")
        let other = try Card.wrappingKey(pin: wrong, certificate: der)
        precondition((try? AES.GCM.open(sealed, using: other, authenticating: der)) == nil)
        precondition((try? AES.GCM.open(sealed, using: secret, authenticating: der + Data([0]))) == nil)
        let own = String(repeating: "a", count: 40)
        let otherID = String(repeating: "b", count: 40)
        precondition(Card.unpaired(own, in: ""))
        precondition(Card.unpaired(own, in: "Hash: \(otherID)\n"))
        precondition(!Card.unpaired(own, in: "Hash: \(otherID)\nHash (legacy): \(own.uppercased())"))
        precondition(!Card.unpaired(own, in: "Hash: malformed"))
        precondition(!Card.unpaired(own, in: "Hash: " + String(repeating: "x", count: 40)))
        precondition(!Card.unpaired(own, in: "unexpected error"))
        print("Passed certificate, signature digest, PIN, encrypted reference and pairing list checks")
    }
}
