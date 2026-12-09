// Murmur for Android: the app (app/), and the relay it's built on (relay/, a build of its own that runs on a computer
// with no Android SDK). docs/ANDROID.md has the whole arrangement.

pluginManagement {
  repositories {
    google()
    mavenCentral()
    gradlePluginPortal()
  }
}

dependencyResolutionManagement {
  repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
  repositories {
    google()
    mavenCentral()
  }
}

rootProject.name = "murmur"
includeBuild("relay")
include(":app")
