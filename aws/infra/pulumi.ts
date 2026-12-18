// Pulumi Automation API plumbing (as in the johnnyhonda.com repo): a CLI pinned to the SDK version,
// installed into .pulumi/ and isolated from any other Pulumi login (PULUMI_HOME=.pulumi, token from .env).
import { spawnSync } from "node:child_process";
import { LocalWorkspace, PulumiCommand, PulumiFn, Stack } from "@pulumi/pulumi/automation";
import { config, pulumiDir } from "./config";

let command: Promise<PulumiCommand> | undefined;

export function pulumiCommand(): Promise<PulumiCommand> {
    command ??= PulumiCommand.install({ root: pulumiDir });
    return command;
}

export async function selectStack(program: PulumiFn): Promise<Stack> {
    if (!process.env.PULUMI_ACCESS_TOKEN) throw new Error("PULUMI_ACCESS_TOKEN missing: add it to aws/.env");
    const stack = await LocalWorkspace.createOrSelectStack(
        { projectName: config.project, stackName: config.stackName, program },
        {
            pulumiCommand: await pulumiCommand(),
            pulumiHome: pulumiDir,
            projectSettings: { name: config.project, runtime: "nodejs" },
            envVars: { PULUMI_SKIP_UPDATE_CHECK: "true" },
        },
    );
    await stack.setConfig("aws:region", { value: config.region });
    return stack;
}

export const streamOutput = { onOutput: (out: string) => process.stdout.write(out), color: "always" as const };

export async function runPulumi(args: string[]) {
    const cli = await pulumiCommand();
    const result = spawnSync(cli.command, args, {
        stdio: "inherit",
        env: { ...process.env, PULUMI_HOME: pulumiDir, PULUMI_SKIP_UPDATE_CHECK: "true" },
    });
    process.exitCode = result.status ?? 1;
}
