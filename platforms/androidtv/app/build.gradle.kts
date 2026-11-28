plugins {
    id("com.android.application")
}

android {
    namespace = "com.kissplayer.probe"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.kissplayer.probe"
        // Android TV back to Nougat. The WebView on any Google-certified set
        // updates through Play independently of the OS level, so a low minSdk
        // does not mean an old Chromium.
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"

        // Generated, not edited into strings.xml. See the note in
        // platforms/exoplayer: a build artefact becoming the committed
        // default is a mistake this repo has now made three times.
        // KISS_START may carry a query or fragment; only the page belongs
        // here, because Tizen strips both and the rest rides in a meta tag.
        resValue("string", "start_page",
                 (System.getenv("KISS_START") ?: "index.html")
                     .substringBefore('#').substringBefore('?'))
    }

    buildTypes {
        release { isMinifyEnabled = false }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // The harness is staged here by ./build.sh androidtv. It is NOT committed:
    // the staged copy carries local-config.js, which holds a real OTNet key.
    sourceSets["main"].assets.srcDir("src/main/assets")
}

dependencies {
    // The one dependency, and it is the reason this target can do DRM at all.
    // WebViewAssetLoader serves the bundled harness from
    // https://appassets.androidplatform.net/ — a SECURE CONTEXT, which is
    // what EME requires. A page at file:// or at http:// on the LAN gets no
    // CDM, which is exactly how the Fire TV and Vega rows ended up at [~].
    implementation("androidx.webkit:webkit:1.12.1")
}
