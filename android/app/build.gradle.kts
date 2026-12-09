// Murmur for Android: a window onto the person's own Murmur (docs/ANDROID.md).

plugins {
  alias(libs.plugins.android.application)
}

android {
  namespace = "com.umbrel.murmur"
  compileSdk = 37

  defaultConfig {
    applicationId = "com.umbrel.murmur"
    minSdk = 29
    targetSdk = 37
    versionCode = 1
    versionName = "0.1.0"
    // Phones and tablets as they are sold, and the emulators people develop on. (32-bit x86 is neither.)
    ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
  }

  buildTypes {
    release {
      isMinifyEnabled = true
      isShrinkResources = true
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
  testImplementation(libs.kotlin.test.junit)
}
