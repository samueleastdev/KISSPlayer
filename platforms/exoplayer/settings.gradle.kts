// Standalone, like platforms/appletv is its own Xcode project. One directory
// per client, because a client is the unit this repo reasons about.
pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositories { google(); mavenCentral() }
}
rootProject.name = "KissProbeExo"
include(":app")
