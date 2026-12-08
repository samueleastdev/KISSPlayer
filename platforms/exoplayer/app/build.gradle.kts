plugins {
    id("com.android.application")
}

android {
    // The player lives in src/exoplayer, shared by every Android client and
    // never duplicated into an app. platforms/ holds the app shell.
    sourceSets["main"].java.srcDirs("src/main/java", "../../../src/exoplayer")

    namespace = "com.kissplayer.exo"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.kissplayer.exo"
        // Deliberately a different applicationId from the WebView wrapper in
        // platforms/androidtv, so both can sit on one device at once. The
        // whole point of this client is the A/B against that one.
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"

        // Build-time values, GENERATED rather than edited into strings.xml.
        //
        // ./build.sh used to sed these into the committed resource file,
        // which meant whatever was last run became the default in git - a
        // LAN address got committed that way once, and a test stream url
        // twice. resValue puts them in the generated resources instead, so
        // there is nothing in the tree to leak.
        resValue("string", "beacon_url", System.getenv("KISS_BEACON") ?: "")
        resValue("string", "stream_url", System.getenv("KISS_STREAM_URL") ?: "")
        resValue("string", "content_id",
                 System.getenv("KISS_CONTENT_ID") ?: "6b09bd23fdada30afaa83121")
    }

    buildTypes {
        release { isMinifyEnabled = false }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // Required by the IMA SDK, which uses java.time on a minSdk of 24
        // where it is not in the platform. The build fails with a clear
        // message naming both media3-exoplayer-ima and interactivemedia if
        // this is off, so it is not a guess - it is the error's instruction.
        isCoreLibraryDesugaringEnabled = true
    }

    // local-config.json is staged here by ./build.sh exoplayer and holds a
    // real OTNet key, so the directory is gitignored exactly as on Vega and
    // the WebView wrapper.
    sourceSets["main"].assets.srcDir("src/main/assets")
}

dependencies {
    // The third stack. Nothing here touches the MSE loader: ExoPlayer parses
    // DASH itself and decodes to its own surface, which is precisely why it
    // is worth having — the two Amazon devices fail inside a WebView and
    // this path never enters one.
    implementation("androidx.media3:media3-exoplayer:1.11.1")
    implementation("androidx.media3:media3-exoplayer-dash:1.11.1")
    implementation("androidx.media3:media3-ui:1.11.1")
    // Client-side ad insertion. contracts/client-side-ads says to use the
    // extension rather than hand-writing a VMAP/VAST stack, and this is it:
    // ImaAdsLoader into AdsMediaSource, a handful of lines against the
    // thousand-odd the hand-written version comes to. It pulls the Google
    // IMA Android SDK transitively, which is the dependency being accepted
    // deliberately and only on the stacks that have a real SDK.
    implementation("androidx.media3:media3-exoplayer-ima:1.11.1")
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")
}
