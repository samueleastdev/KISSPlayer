plugins {
    id("com.android.application")
}

android {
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
    }

    buildTypes {
        release { isMinifyEnabled = false }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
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
}
