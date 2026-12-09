// Murmur's relay for Android, built by itself (docs/IOS.md has the iPhone twin, ios/MurmurKit).
// The Android app pulls it in with includeBuild("relay"), and both use the wrapper and the catalog one folder up:
// `./gradlew -p relay test` from android/.

pluginManagement {
  repositories {
    gradlePluginPortal()
    mavenCentral()
  }
}

dependencyResolutionManagement {
  repositories {
    mavenCentral()
  }
  versionCatalogs {
    create("libs") {
      from(files("../gradle/libs.versions.toml"))
    }
  }
}

rootProject.name = "relay"
