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
    useJUnitPlatform()
    testLogging {
        events("passed", "skipped", "failed")
        showStandardStreams = false
    }
}

tasks.register<JavaExec>("runEval") {
    group = "harness"
    description = "Run the Eval Harness against OpenRouter models"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass.set("com.harness.eval.EvalMain")
}

tasks.register<JavaExec>("runAgent") {
    group = "harness"
    description = "Run the Browser Agent Harness against Hacker News"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass.set("com.harness.agent.AgentMain")
}

tasks.register<JavaExec>("installPlaywright") {
    group = "harness"
    description = "Install Playwright Chromium browser binary"
    classpath = sourceSets.main.get().runtimeClasspath
    mainClass.set("com.microsoft.playwright.CLI")
    args("install", "chromium")
}
