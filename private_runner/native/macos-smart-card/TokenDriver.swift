import CryptoKit
import CryptoTokenKit
import Foundation

final class TokenDriver: TKTokenDriver, TKTokenDriverDelegate, TKTokenDelegate {
    override init() {
        super.init()
        delegate = self
    }

    func tokenDriver(_ driver: TKTokenDriver, tokenFor config: TKToken.Configuration) throws -> TKToken {
        guard SecureEnclave.isAvailable, Card.identity(config) != nil else { throw TKError(.tokenNotFound) }
        let token = TKToken(tokenDriver: driver, instanceID: config.instanceID)
        token.delegate = self
        return token
    }

    func createSession(_ token: TKToken) throws -> TKTokenSession {
        let session = CardSession(token: token)
        session.delegate = session
        return session
    }
}

private final class PINRequest: TKTokenSmartCardPINAuthOperation {
    weak var owner: CardSession?

    override func finish() throws {
        defer { pin = nil }
        guard let owner else { throw TKError(.authenticationFailed) }
        try owner.authenticate(self)
    }
}

// The timeout runs outside the CryptoTokenKit callbacks. Both paths use lock
// for all access to the pending operation and the one-use grant.
private final class CardSession: TKTokenSession, TKTokenSessionDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private weak var pending: PINRequest?
    private var grant: (key: DeviceKey, expires: ContinuousClock.Instant)?

    func tokenSession(_ session: TKTokenSession, supports operation: TKTokenOperation,
                      keyObjectID: Any, algorithm: TKTokenKeyAlgorithm) -> Bool {
        session === self && operation == .signData && keyObjectID as? String == Card.keyID &&
            (algorithm.isAlgorithm(.ecdsaSignatureDigestX962SHA256) ||
             algorithm.isAlgorithm(.ecdsaSignatureDigestX962))
    }

    func tokenSession(_ session: TKTokenSession, beginAuthFor operation: TKTokenOperation,
                      constraint: Any) throws -> TKTokenAuthOperation {
        guard session === self, operation == .signData, constraint as? String == "PIN"
        else { throw TKError(.authenticationFailed) }
        let request = PINRequest()
        request.owner = self
        request.apduTemplate = nil
        request.pinFormat.minPINLength = Card.digits.lowerBound
        request.pinFormat.maxPINLength = Card.digits.upperBound
        request.pinFormat.pinBlockByteLength = Card.digits.upperBound
        lock.withLock {
            grant = nil
            pending = request
        }
        return request
    }

    func authenticate(_ request: PINRequest) throws {
        try lock.withLock {
            guard pending === request else { throw TKError(.authenticationFailed) }
            pending = nil
            guard let pin = request.pin, !pin.isEmpty else { throw TKError(.authenticationNeeded) }
            let config = token.configuration
            guard let sealed = config.configurationData, let identity = Card.identity(config),
                  let key = try? Card.open(sealed, certificate: identity.certificate, pin: pin)
            else { throw TKError(.authenticationFailed) }
            let expires = ContinuousClock.now + .seconds(10)
            grant = (key, expires)
            Task.detached { [weak self] in
                try? await Task.sleep(until: expires, clock: .continuous)
                guard let self else { return }
                self.lock.withLock {
                    if self.grant?.expires == expires { self.grant = nil }
                }
            }
        }
    }

    func tokenSession(_ session: TKTokenSession, sign digest: Data,
                      keyObjectID: Any, algorithm: TKTokenKeyAlgorithm) throws -> Data {
        try lock.withLock {
            defer { grant = nil }
            guard tokenSession(session, supports: .signData, keyObjectID: keyObjectID, algorithm: algorithm)
            else { throw TKError(.badParameter) }
            guard let grant, ContinuousClock.now < grant.expires else { throw TKError(.authenticationNeeded) }
            if digest.count == 64 && algorithm.isAlgorithm(.ecdsaSignatureDigestX962) {
                return try grant.key.signature(for: CardDigest<SHA512.Digest>(digest)).derRepresentation
            }
            return try grant.key.signature(for: CardDigest<SHA256.Digest>(digest)).derRepresentation
        }
    }
}
