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
val playwrightVersion = "1.50.0"
val junitVersion = "5.11.4"

dependencies {
    implementation(platform("dev.langchain4j:langchain4j-bom:$langchain4jVersion"))
    implementation("dev.langchain4j:langchain4j")
    implementation("dev.langchain4j:langchain4j-open-ai")

    implementation("com.microsoft.playwright:playwright:$playwrightVersion")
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
    useJUnitPlatform {
        excludeTags("e2e")
    }
    testLogging {
        events("passed", "skipped", "failed")
        showStandardStreams = false
    }
}

tasks.register<Test>("e2eTest") {
    group = "verification"
    description = "Run real Playwright headless browser E2E tests against built-in LocalHnServer"
    testClassesDirs = sourceSets.test.get().output.classesDirs
    classpath = sourceSets.test.get().runtimeClasspath
    useJUnitPlatform {
        includeTags("e2e")
    }
    testLogging {
        events("passed", "skipped", "failed")
        showStandardStreams = true
    }
}

tasks.register<JavaExec>("runEval") {
    group = "harness"
    description = "Run the Eval Harness against configured LLM endpoints"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass.set("com.harness.eval.EvalMain")
}

tasks.register<JavaExec>("runAgent") {
    group = "harness"
    description = "Run the Browser Agent Harness (defaults to built-in LocalHnServer)"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass.set("com.harness.agent.AgentMain")
}

tasks.register<JavaExec>("runCodingAgent") {
    group = "harness"
    description = "Run the Coding Workspace Harness against a temporary buggy sandbox project"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass.set("com.harness.coding.CodingMain")
}

tasks.register<JavaExec>("installPlaywright") {
    group = "harness"
    description = "Install Playwright Chromium browser binary"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass.set("com.microsoft.playwright.CLI")
    args("install", "chromium")
}
