// Local development stack for Vireo: MongoDB (single-node replica set, the app
// uses transactions), the mock provider API and the Next.js app.
// Run with `dotnet run` here, or set this project as startup in Visual Studio.

#pragma warning disable ASPIREMONGODB001 // WithReplicaSet is experimental.

var builder = DistributedApplication.CreateBuilder(args);

const string repoRoot = "../..";
// Local test account: admin, Ultra plan, credits reset on every start.
const string devAccount = "admin@vireo.test";

var mongo = builder.AddMongoDB("mongo")
    .WithReplicaSet("vireo")
    .WithDataVolume("vireo-mongo");

// Mock of the Higgsfield REST API (scripts/mock-higgsfield.ts).
var mock = builder.AddJavaScriptApp("mock-higgsfield", repoRoot, "mock:higgsfield")
    .WithPnpm()
    .WithHttpEndpoint(port: 4010, env: "MOCK_HF_PORT", isProxied: false);

// Runware: the real API when a key is in the user secrets
// (`dotnet user-secrets set Parameters:runware-api-key <key>`), else the mock.
var useRealRunware = !string.IsNullOrWhiteSpace(
    builder.Configuration["Parameters:runware-api-key"]);
var mockRunware = useRealRunware
    ? null
    : builder.AddJavaScriptApp("mock-runware", repoRoot, "mock:runware")
        .WithPnpm()
        .WithHttpEndpoint(port: 4020, env: "MOCK_RUNWARE_PORT", isProxied: false);

// ElevenLabs: the real API when a key is in the user secrets
// (`dotnet user-secrets set Parameters:elevenlabs-api-key <key>`), else the mock.
var useRealElevenLabs = !string.IsNullOrWhiteSpace(
    builder.Configuration["Parameters:elevenlabs-api-key"]);
var mockElevenLabs = useRealElevenLabs
    ? null
    : builder.AddJavaScriptApp("mock-elevenlabs", repoRoot, "mock:elevenlabs")
        .WithPnpm()
        .WithHttpEndpoint(port: 4030, env: "MOCK_ELEVENLABS_PORT", isProxied: false);

// Creates indexes and seeds the Effects presets, then exits (scripts/db-init.ts).
var dbInit = builder.AddJavaScriptApp("db-init", repoRoot, "db:init")
    .WithPnpm()
    .WithEnvironment("MONGODB_URI", mongo)
    .WithEnvironment("MONGODB_DB", "vireo-studio")
    .WaitFor(mongo);

// Creates or refreshes the test account, then exits (scripts/dev-account.ts).
var account = builder.AddJavaScriptApp("dev-account", repoRoot, "dev:account")
    .WithPnpm()
    .WithEnvironment("MONGODB_URI", mongo)
    .WithEnvironment("MONGODB_DB", "vireo-studio")
    .WithEnvironment("DEV_ACCOUNT_EMAIL", devAccount)
    .WaitForCompletion(dbInit);

var web = builder.AddJavaScriptApp("web", repoRoot, "dev")
    .WithPnpm()
    .WithHttpEndpoint(port: 3100, env: "PORT", isProxied: false)
    .WithEnvironment("MONGODB_URI", mongo)
    .WithEnvironment("MONGODB_DB", "vireo-studio")
    .WithEnvironment("HF_API_BASE_URL", mock.GetEndpoint("http"))
    .WithEnvironment("HF_CREDENTIALS", "mock:mock")
    // The mock prices every request at $0.010, which would block cheaper models.
    .WithEnvironment("HF_PRICE_GUARD", "false")
    .WithEnvironment("APP_URL", "http://localhost:3100")
    .WithEnvironment("AUTH_URL", "http://localhost:3100")
    .WithEnvironment("AUTH_SECRET", builder.AddParameter("auth-secret", secret: true))
    .WithEnvironment("SIGNUP_BONUS_CREDITS", "200")
    .WithEnvironment("ADMIN_EMAILS", devAccount)
    .WithEnvironment("E2E_TEST_MODE", "true")
    .WaitFor(mongo)
    .WaitForCompletion(dbInit)
    .WaitForCompletion(account)
    .WaitFor(mock);

if (mockRunware is null)
    web.WithEnvironment("RUNWARE_API_KEY",
        builder.AddParameter("runware-api-key", secret: true));
else
    web.WithEnvironment("RUNWARE_API_BASE_URL", mockRunware.GetEndpoint("http"))
        .WithEnvironment("RUNWARE_API_KEY", "mock")
        .WaitFor(mockRunware);

if (mockElevenLabs is null)
    web.WithEnvironment("ELEVENLABS_API_KEY",
        builder.AddParameter("elevenlabs-api-key", secret: true));
else
    web.WithEnvironment("ELEVENLABS_API_BASE_URL", mockElevenLabs.GetEndpoint("http"))
        .WithEnvironment("ELEVENLABS_API_KEY", "mock")
        .WaitFor(mockElevenLabs);

builder.Build().Run();
