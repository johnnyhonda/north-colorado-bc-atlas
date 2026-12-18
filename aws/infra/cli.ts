// Entry point for the package.json scripts: yarn preview | deploy | nightly | logs | teardown | pulumi.
// Local only (there is no CI): AWS credentials come from the johnnyhonda profile, Pulumi's from aws/.env.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline/promises";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import * as esbuild from "esbuild";
import { buildDir, config, repoRoot, setupEnv, siteUrl } from "./config";
import { runPulumi, selectStack, streamOutput } from "./pulumi";
import { SiteOptions, siteProgram } from "./site";
import { invalidate, listSiteFiles, siteVersion, syncSite } from "./sync";

// Bundle worker/index.js inside the Lambda wrapper (the AWS SDK is in the Node 22 runtime already)
async function buildLambda() {
    fs.rmSync(buildDir, { recursive: true, force: true });
    await esbuild.build({
        entryPoints: [path.join(__dirname, "..", "lambda", "handler.mjs")],
        outfile: path.join(buildDir, "index.mjs"),
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node22",
        external: ["@aws-sdk/*"],
        logLevel: "warning",
    });
    fs.mkdirSync(path.join(buildDir, "assets"));
    fs.copyFileSync(path.join(repoRoot, "sw.js"), path.join(buildDir, "assets", "sw.js"));
}

async function stackFor(options: Partial<SiteOptions> = {}) {
    await buildLambda();
    const files = listSiteFiles();
    const opts: SiteOptions = { enabled: true, siteVersion: siteVersion(files), ...options };
    return { stack: await selectStack(siteProgram(opts)), files };
}

// yarn preview [--teardown]
async function preview(args: string[]) {
    const { stack } = await stackFor(args.includes("--teardown") ? { enabled: false } : {});
    await stack.preview({ ...streamOutput, diff: true });
}

// Stand up or update everything, upload changed site files, then clear the CDN cache if any changed.
async function deploy() {
    const { stack, files } = await stackFor();
    const result = await stack.up(streamOutput);
    const changed = await syncSite(config.siteBucket, files);
    const distributionId = result.outputs.distributionId?.value;
    if (changed && distributionId) {
        console.log("Site files changed: invalidating CloudFront cache");
        await invalidate(distributionId);
    }
    console.log(`Done: ${siteUrl()} (distribution ${distributionId})`);
}

// Run the nightly job now (what EventBridge does at 12:30 UTC) and print its report
async function nightly() {
    const lambda = new LambdaClient({});
    const r = await lambda.send(new InvokeCommand({ FunctionName: config.project, Payload: JSON.stringify({ nightly: true }) }));
    const out = Buffer.from(r.Payload ?? []).toString("utf8");
    if (r.FunctionError) throw new Error(`nightly failed: ${out}`);
    console.log(JSON.stringify(JSON.parse(out), null, 2));
}

// yarn logs [--follow] [--since 2h]: the Lambda's CloudWatch logs
async function logs(args: string[]) {
    const result = spawnSync("aws", ["logs", "tail", `/aws/lambda/${config.project}`, "--since", "1h", ...args], { stdio: "inherit" });
    process.exitCode = result.status ?? 1;
}

// Take the site offline (CloudFront, certificate, DNS, Lambda, schedule); both buckets are kept.
async function teardown(args: string[]) {
    await confirm("Take the site offline (CloudFront, certificate, DNS, Lambda and schedule deleted; buckets kept).", args);
    const { stack } = await stackFor({ enabled: false });
    await stack.up(streamOutput);
    console.log("Site torn down. `yarn deploy` brings it back.");
}

async function confirm(message: string, args: string[]) {
    if (args.includes("--yes")) return;
    if (!process.stdin.isTTY) throw new Error(`${message}\nPass --yes to confirm non-interactively.`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`${message}\nType ${config.domain} to confirm: `);
    rl.close();
    if (answer.trim() !== config.domain) throw new Error("Aborted");
}

const commands: Record<string, (args: string[]) => Promise<void>> = {
    preview, deploy, nightly, logs, teardown, pulumi: runPulumi,
};

async function main() {
    setupEnv();
    const [name, ...args] = process.argv.slice(2);
    const command = commands[name];
    if (!command) throw new Error(`usage: yarn <${Object.keys(commands).join("|")}>`);
    await command(args);
}

main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
