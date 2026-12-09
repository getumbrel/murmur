// Everything in Murmur for Android that isn't a view: the relay that puts the person's own Murmur on a local
// address, the copy of the app it keeps for when that Murmur can't be reached, and finding a Murmur to connect to.
// Plain Kotlin on the JVM with no Android classes, so `./gradlew test` and `./gradlew run` exercise it on a
// computer with no Android SDK. It's the Kotlin twin of ios/MurmurKit.

import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
  alias(libs.plugins.kotlin.jvm)
  `java-library`
  application
}

group = "com.umbrel.murmur"
version = "0.1.0"

kotlin {
  // Built with JDK 21, for Java 17's bytecode and library, which Android takes.
  jvmToolchain(21)
  explicitApi()
  compilerOptions {
    jvmTarget.set(JvmTarget.JVM_17)
    freeCompilerArgs.add("-Xjdk-release=17")
  }
}

tasks.withType<JavaCompile>().configureEach {
  options.release.set(17)
}

dependencies {
  // Part of what the library hands the app (the `own` calls answer with JSON).
  api(libs.kotlinx.serialization.json)
  testImplementation(kotlin("test"))
}

application {
  // The relay on a computer, for working on it with a browser in the web view's place.
  mainClass.set("com.umbrel.murmur.relay.dev.MainKt")
}

tasks.test {
  useJUnitPlatform()
  // MURMUR_LIVE_UMBREL names a real Umbrel for the one test that talks to one (TrustTest); it's skipped without it.
  testLogging {
    events("failed", "skipped")
    exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
  }
}
