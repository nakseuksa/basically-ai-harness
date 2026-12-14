plugins {
    java
}

group = "com.harness"
version = "1.0.0"

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(21))
    }
}

repositories {
    maven {
        name = "GoogleMavenCentralMirror"
        url = uri("https://maven-central.storage-download.googleapis.com/maven2/")
    }
    mavenCentral()
}

val langchain4jVersion = "1.24.1"
val junitVersion = "5.11.4"

dependencies {
    implementation(platform("dev.langchain4j:langchain4j-bom:$langchain4jVersion"))
    implementation("dev.langchain4j:langchain4j")
    implementation("dev.langchain4j:langchain4j-open-ai")

    implementation("com.fasterxml.jackson.core:jackson-databind:2.18.2")
    implementation("io.github.cdimascio:dotenv-java:3.0.2")
    implementation("org.slf4j:slf4j-simple:2.0.16")

    testImplementation(platform("org.junit:junit-bom:$junitVersion"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.withType<JavaCompile> {
    options.encoding = "UTF-8"
    options.compilerArgs.add("-parameters")
}

tasks.test {
    useJUnitPlatform()
    testLogging {
        events("passed", "skipped", "failed")
        showStandardStreams = false
    }
}

tasks.register<JavaExec>("runEval") {
    group = "harness"
    description = "Run the Eval Harness against configured LLM endpoints"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass.set("com.harness.eval.EvalMain")
}
