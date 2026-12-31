import CryptoKit
import CryptoTokenKit
import Foundation

// Local, self-signed X.509 leaf. macOS pairs the public key directly.
// TKBERTLVRecord handles DER lengths. No CA or trust-store changes are needed.
func certificate(publicKey: P256.Signing.PublicKey,
                 sign: (Data) throws -> P256.Signing.ECDSASignature) throws -> Data {
    typealias DER = TKBERTLVRecord
    let algorithm = DER(tag: 0x30, records: [
        DER(tag: 0x06, value: Data([0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2])) // ecdsa-with-SHA256
    ])
    let name = DER(tag: 0x30, records: [DER(tag: 0x31, records: [DER(tag: 0x30, records: [
        DER(tag: 0x06, value: Data([0x55, 4, 3])), DER(tag: 0x0c, value: Data(Card.name.utf8))
    ])])])
    let date = DateFormatter()
    date.locale = Locale(identifier: "en_US_POSIX")
    date.timeZone = TimeZone(secondsFromGMT: 0)
    date.dateFormat = "yyMMddHHmmss'Z'"
    let now = Date()
    let validity = DER(tag: 0x30, records: [-300.0, 365 * 86400.0].map {
        DER(tag: 0x17, value: Data(date.string(from: now.addingTimeInterval($0)).utf8))
    })
    let usage = DER(tag: 0x30, records: [
        DER(tag: 0x06, value: Data([0x55, 0x1d, 0x0f])),
        DER(tag: 0x01, value: Data([0xff])),
        DER(tag: 0x04, value: Data([3, 2, 7, 0x80])) // digitalSignature only
    ])
    let serial = Data([1]) + Data(SHA256.hash(data: publicKey.derRepresentation).prefix(15))
    let body = DER(tag: 0x30, value:
        DER(tag: 0xa0, records: [DER(tag: 2, value: Data([2]))]).data +
        DER(tag: 2, value: serial).data + algorithm.data + name.data + validity.data +
        name.data + publicKey.derRepresentation + DER(tag: 0xa3, records: [DER(tag: 0x30, records: [usage])]).data)
    let signature = try sign(body.data)
    guard publicKey.isValidSignature(signature, for: body.data) else { throw TKError(.badParameter) }
    return DER(tag: 0x30, records: [
        body, algorithm, DER(tag: 3, value: Data([0]) + signature.derRepresentation)
    ]).data
}
