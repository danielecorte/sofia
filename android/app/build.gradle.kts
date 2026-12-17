plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// La scena 3D è la stessa del desktop: app.js, look.js e style.css vengono da frontend/renderer,
// three.js e three-vrm da frontend/node_modules (cd frontend && npm ci --omit=dev).
val frontend = rootProject.file("../frontend")
val webOut = layout.buildDirectory.dir("generated/web")

val copyWeb by tasks.registering(Copy::class) {
    val nm = File(frontend, "node_modules")
    doFirst {
        if (!File(nm, "three/build/three.module.js").exists()) {
            throw GradleException("Mancano three.js e three-vrm: esegui «cd frontend && npm ci --omit=dev»")
        }
    }
    into(webOut.map { it.dir("web") })
    from("src/main/web")
    from(File(frontend, "renderer")) { include("app.js", "look.js", "style.css", "editor.js", "editor.css", "setup.css") }
    // L'editor dell'avatar è quello del desktop: cambiano solo i percorsi delle librerie e il ponte verso l'app.
    from(File(frontend, "renderer")) {
        include("editor.html")
        filter { line ->
            when {
                "Content-Security-Policy" in line || "content=\"default-src" in line -> ""
                "</head>" in line -> "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no\">\n" +
                    "  <link rel=\"stylesheet\" href=\"android-editor.css\">\n  <script src=\"editor-bridge.js\"></script>\n</head>"
                else -> line
                    .replace("../node_modules/three/build/", "./vendor/three/")
                    .replace("../node_modules/three/examples/jsm/", "./vendor/three/addons/")
                    .replace("../node_modules/@pixiv/three-vrm/lib/three-vrm.module.js", "./vendor/three-vrm.module.min.js")
            }
        }
    }
    from(File(nm, "three/build")) { include("three.module.js", "three.core.js"); into("vendor/three") }
    from(File(nm, "three/examples/jsm")) {
        include("loaders/GLTFLoader.js", "utils/BufferGeometryUtils.js", "utils/SkeletonUtils.js")
        into("vendor/three/addons")
    }
    from(File(nm, "@pixiv/three-vrm/lib")) { include("three-vrm.module.min.js"); into("vendor") }
}

android {
    namespace = "com.github.danielecorte.sofia"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.github.danielecorte.sofia"
        minSdk = 26
        targetSdk = 36
        versionCode = 2
        versionName = "0.2.0-beta.5"
        // Solo ARM (i tablet veri): le librerie x86 di ONNX Runtime servirebbero solo agli emulatori (~90 MB).
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Firma di debug: basta per installarla sul proprio telefono.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    sourceSets["main"].assets.srcDir(webOut)
    sourceSets["main"].assets.srcDir("src/main/assets-ml") // modelli che riconoscono persone e volti (standby, famiglia)
    androidResources { noCompress += listOf("tflite", "onnx") }
    packaging {
        resources.excludes += setOf("META-INF/DEPENDENCIES", "META-INF/LICENSE*", "META-INF/NOTICE*", "META-INF/*.kotlin_module", "META-INF/versions/**")
    }
}

tasks.named("preBuild") { dependsOn(copyWeb) }

dependencies {
    implementation("com.anthropic:anthropic-java:3.22.0")
    implementation("androidx.webkit:webkit:1.15.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.mediapipe:tasks-vision:0.10.26")
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.32.0") // SFace: impronta dei volti
}
