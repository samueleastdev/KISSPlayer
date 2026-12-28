import Foundation

/// Where this app keeps what the device has taught the player.
///
/// THE HOST HOLDS STORAGE, NOT THE PLAYER. `contracts/player-api` permits
/// exactly one thing to be asked of an application — where the device keeps
/// files — because that is the one thing a player cannot derive.
/// `DeviceProfile` is a pure fold with no storage in it, so this is the Apple
/// half of what `platforms/harness/device-store.js` is on the web and a
/// registry section would be on Roku.
///
/// DELIBERATELY TINY AND DELIBERATELY FORGIVING, the same way the web one is:
///
/// > **A profile that cannot be read is the same as a device nobody has
/// > tested**, which is a supported state rather than an error.
///
/// So every failure path returns `nil` and every write failure is swallowed.
/// A corrupt profile must not stop playback — `contracts/buffer` already
/// treats a cap of 0 as *not measured* and applies its own preference, which
/// is the right answer for a set this app has never successfully read.
enum DeviceProfileStore {

    /// One key per device-and-firmware, because `DeviceProfile` keys itself
    /// the same way and a stale profile for another firmware is discarded on
    /// read anyway. Keeping them in separate defaults keys means a simulator
    /// and a real set on the same account do not overwrite each other.
    private static let prefix = "kiss.deviceProfile."

    private static func key(for platform: DeviceProfile.Platform?) -> String {
        prefix + DeviceProfile.key(for: platform)
    }

    /// What this device taught us before, or nil.
    ///
    /// A DECODE ERROR IS NOT WORTH REPORTING. The profile is advisory: the
    /// player asks for a buffer cap and a decode ceiling and does the sensible
    /// thing without them. Surfacing "your stored profile is corrupt" to a
    /// viewer trying to watch something would be the wrong trade, and the
    /// schema check inside `DeviceProfile` discards anything stale regardless.
    static func load(_ platform: DeviceProfile.Platform?) -> DeviceProfile? {
        guard let data = UserDefaults.standard.data(forKey: key(for: platform)) else {
            return nil
        }
        return try? JSONDecoder().decode(DeviceProfile.self, from: data)
    }

    /// Store what this session taught. Best effort, silently.
    static func save(_ profile: DeviceProfile, _ platform: DeviceProfile.Platform?) {
        guard let data = try? JSONEncoder().encode(profile) else { return }
        UserDefaults.standard.set(data, forKey: key(for: platform))
    }

    /// For a probe run that should start from nothing, and for a viewer who
    /// wants the set to forget. Not wired to any UI yet; the demo app has no
    /// settings screen.
    static func forget(_ platform: DeviceProfile.Platform?) {
        UserDefaults.standard.removeObject(forKey: key(for: platform))
    }

    /// The platform triple this app runs as, so the stored key matches the one
    /// `Capabilities.device()` already reports in a probe report. Keeping the
    /// two in step matters: a profile keyed differently from the report is a
    /// profile nobody can correlate with the evidence that produced it.
    static func platform() -> DeviceProfile.Platform {
        #if os(tvOS)
        let name = "tvos"
        #elseif os(iOS)
        let name = "ios"
        #else
        let name = "macos"
        #endif
        let os = ProcessInfo.processInfo.operatingSystemVersion
        return DeviceProfile.Platform(
            name: name,
            version: "\(os.majorVersion).\(os.minorVersion)",
            model: deviceModel())
    }

    /// The hardware identifier, which is what distinguishes an Apple TV 4K
    /// from an Apple TV HD — two devices with very different decoders and the
    /// same tvOS version.
    private static func deviceModel() -> String {
        var sysinfo = utsname()
        uname(&sysinfo)
        let raw = withUnsafeBytes(of: &sysinfo.machine) { bytes in
            String(decoding: bytes.prefix(while: { $0 != 0 }), as: UTF8.self)
        }
        return raw.isEmpty ? "unknown" : raw
    }
}
