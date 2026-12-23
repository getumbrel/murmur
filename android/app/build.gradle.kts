// Murmur for Android: a window onto the person's own Murmur (docs/ANDROID.md).

import java.util.Properties

plugins {
  alias(libs.plugins.android.application)
}

/**
 * A build value for notifications with the app closed (docs/ANDROID.md, "Notifications"): from `-P`, android/local.properties
 * or the environment, in that order, and empty when none says. Nothing of Firebase's is in the repository: a build without
 * these has no notifications, exactly like an iPhone build with no `MurmurPushURL`.
 */
val local = Properties().apply {
  rootProject.file("local.properties").takeIf { it.exists() }?.reader()?.use { load(it) }
}
fun given(name: String): String =
  (providers.gradleProperty(name).orNull ?: local.getProperty(name) ?: providers.environmentVariable(name).orNull ?: "").trim()
fun quoted(value: String): String = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
  namespace = "com.umbrel.murmur"
  compileSdk = 37

  defaultConfig {
    applicationId = "com.umbrel.murmur"
    minSdk = 29
    testInstrumentationRunner = "com.umbrel.murmur.CardChecks"
    targetSdk = 37
    versionCode = 6
    versionName = "0.2.2"
    // Phones and tablets as they are sold, and the emulators people develop on. (32-bit x86 is neither.)
    ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
    // The forwarder this build signs up at (push/), and the Firebase app it's registered as with Google: the four values
    // from the Firebase console's Android app (google-services.json's project_id, mobilesdk_app_id, current_key and
    // project_number). All five or none.
    for (name in listOf("MURMUR_PUSH_URL", "MURMUR_FCM_PROJECT_ID", "MURMUR_FCM_APP_ID", "MURMUR_FCM_API_KEY", "MURMUR_FCM_SENDER_ID")) {
      buildConfigField("String", name, quoted(given(name)))
    }
  }

  buildTypes {
    release {
      isMinifyEnabled = true
      isShrinkResources = true
      ndk { debugSymbolLevel = "SYMBOL_TABLE" }
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
      // Unsigned: a release is signed with someone's own key (docs/ANDROID.md).
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  buildFeatures {
    buildConfig = true
  }

  packaging {
    resources {
      // iroh's desktop libraries, which come with it from its plain JVM build: an Android app has its own per ABI.
      excludes += listOf("darwin-*/**", "linux-*/**", "win32-*/**")
    }
  }

  lint {
    // The relay is the app's own code, built beside it.
    checkDependencies = false
  }
}

kotlin {
  jvmToolchain(21)
}

dependencies {
  implementation(libs.relay)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.activity.ktx)
  implementation(libs.androidx.webkit)
  implementation(libs.androidx.browser)
  implementation(libs.androidx.window)
  implementation(libs.androidx.core.splashscreen)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.iroh.android)
  // In place of the JNA iroh-android asks for (see the catalog): the Android build of it, with a native library per ABI.
  implementation(libs.jna) { artifact { type = "aar" } }
  // Started by hand from the build values above (no google-services plugin, no config file), and only when they're there.
  implementation(libs.firebase.messaging)
  implementation(libs.play.review)
  implementation(libs.androidx.fragment)
  testImplementation(libs.kotlin.test.junit)
}
