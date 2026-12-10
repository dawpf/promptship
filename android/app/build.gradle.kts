plugins {
    id("com.android.application") version "8.6.1"
}

android {
    namespace = "dev.promptship.app"
    compileSdk = 35

    defaultConfig {
        applicationId = providers.gradleProperty("promptshipAppId").getOrElse("dev.promptship.app")
        minSdk = 24
        targetSdk = 34
        versionCode = providers.gradleProperty("promptshipVersion").getOrElse("1").toInt()
        versionName = "V$versionCode"
        manifestPlaceholders["applicationLabel"] = providers.gradleProperty("promptshipTitle").getOrElse("PromptShip")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    val keystore = providers.environmentVariable("PROMPTSHIP_APK_SIGNING_KEYSTORE").orNull
    if (!keystore.isNullOrBlank()) {
        signingConfigs {
            create("promptship") {
                storeFile = file(keystore)
                storePassword = providers.environmentVariable("PROMPTSHIP_APK_SIGNING_STORE_PASSWORD").get()
                keyAlias = providers.environmentVariable("PROMPTSHIP_APK_SIGNING_ALIAS").get()
                keyPassword = providers.environmentVariable("PROMPTSHIP_APK_SIGNING_KEY_PASSWORD").get()
            }
        }
        buildTypes.named("release") {
            signingConfig = signingConfigs.getByName("promptship")
        }
    }
}
