import Foundation

/// The module's error type. It used to borrow `OTNet.Err`, which tied the
/// player to one content source; a player does not know what OTNet is.
struct KissPlayerError: LocalizedError {
    let errorDescription: String?
    static func message(_ m: String) -> KissPlayerError {
        KissPlayerError(errorDescription: m)
    }
}
