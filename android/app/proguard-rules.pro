# iroh's Kotlin is generated (UniFFI) and reaches its native library through JNA, which finds classes, fields and
# callbacks by name at run time: none of it may be renamed or removed.
-keep class computer.iroh.** { *; }
-keep class com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.** { public *; }
-keep class * implements com.sun.jna.** { *; }
# JNA's desktop parts, which an Android build never reaches.
-dontwarn java.awt.**
-dontwarn com.sun.jna.**
