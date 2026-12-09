// Murmur for Android. The app's own build is app/build.gradle.kts.

buildscript {
  dependencies {
    // The Kotlin that AGP's built-in Kotlin compiles the app with: the same as the relay's.
    classpath(libs.kotlin.gradle.plugin)
  }
}

plugins {
  alias(libs.plugins.android.application) apply false
}
