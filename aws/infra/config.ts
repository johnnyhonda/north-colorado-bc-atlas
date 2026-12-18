import * as fs from "node:fs";
import * as path from "node:path";

export const config = {
    // Like the original's wasatch-bc-atlas.<account>.workers.dev, on a subdomain of johnnyhonda.com
    domain: "north-colorado-bc-atlas.johnnyhonda.com",
    hostedZoneId: "Z3VAJESJZY4D01", // johnnyhonda.com; only this subdomain's records are managed here
    siteBucket: "north-colorado-bc-atlas-site-972624194391",
    // The worker's KV (scorecard history, wind, corrections) as S3 objects under kv/: kept across deploys
    dataBucket: "north-colorado-bc-atlas-data-972624194391",
    accountId: "972624194391",
    region: "us-east-1", // CloudFront requires the ACM certificate here
    awsProfile: "johnnyhonda", // local runs only: there is no CI, so nobody else can deploy
    stackName: "prod",
    project: "north-colorado-bc-atlas",
    // 12:30 UTC, as in wrangler.jsonc: after the overnight model runs and SNOTEL's midnight reading
    nightlyCron: "cron(30 12 * * ? *)",
} as const;

export const awsDir = path.resolve(__dirname, "..");
export const repoRoot = path.resolve(awsDir, "..");
export const buildDir = path.join(awsDir, ".build", "lambda");
// Pinned Pulumi CLI, plugins and PULUMI_HOME, private to this folder (gitignored).
export const pulumiDir = path.join(awsDir, ".pulumi");

// Must run before any AWS or Pulumi client is created.
export function setupEnv() {
    const nodeMajor = Number(process.versions.node.split(".")[0]);
    if (nodeMajor < 22) throw new Error(`Node 22+ required, found ${process.versions.node} (nvm use)`);
    if (process.env.CI) throw new Error("Deploys run only from a local machine with the johnnyhonda AWS profile");
    const envFile = path.join(awsDir, ".env");
    if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
    process.env.AWS_PROFILE ??= config.awsProfile;
    process.env.AWS_REGION = config.region;
    process.env.AWS_DEFAULT_REGION = config.region;
}

export const siteUrl = () => `https://${config.domain}/`;
