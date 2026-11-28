// Standalone Gradle build, not part of any other project here. The harness
// is staged into app/src/main/assets by ./build.sh androidtv.
pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositories { google(); mavenCentral() }
}
rootProject.name = "KissProbeTV-Android"
include(":app")
