// Site files: everything the Cloudflare deploy served (the repo root minus .assetsignore), uploaded to the
// site bucket by content hash. Files are read from this machine, so git-ignored local files such as
// logos/ (trademarks and supplied photos) are published too.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront";
import { DeleteObjectsCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import * as mime from "mime-types";
import { repoRoot } from "./config";

export interface SiteFile { key: string; file: string; md5: string }

// sw.js is served by the Lambda (stamped with the deploy's version), so it isn't uploaded
const ALWAYS_SKIP = new Set([".DS_Store", "__pycache__", "node_modules", "sw.js"]);

export function listSiteFiles(): SiteFile[] {
    const ignore = new Set(fs.readFileSync(path.join(repoRoot, ".assetsignore"), "utf8")
        .split("\n").map(l => l.trim().replace(/^\/|\/$/g, "")).filter(l => l && !l.startsWith("#")));
    const out: SiteFile[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            const key = path.relative(repoRoot, full).split(path.sep).join("/");
            if (ignore.has(key) || ALWAYS_SKIP.has(entry.name)) continue;
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile()) out.push({ key, file: full, md5: createHash("md5").update(fs.readFileSync(full)).digest("hex") });
        }
    };
    walk(repoRoot);
    return out.sort((a, b) => a.key.localeCompare(b.key));
}

export const siteVersion = (files: SiteFile[]) =>
    createHash("sha256").update(files.map(f => `${f.key} ${f.md5}`).join("\n")).digest("hex").slice(0, 12);

const contentType = (key: string) => {
    if (key.endsWith(".js") || key.endsWith(".mjs")) return "text/javascript; charset=utf-8";
    if (key.endsWith(".webmanifest")) return "application/manifest+json";
    const type = mime.lookup(key) || "application/octet-stream";
    return /^(text\/|application\/(json|geo\+json|xml)|image\/svg)/.test(type) ? `${type}; charset=utf-8` : type;
};
// Browsers check back each time (as Cloudflare served them); CloudFront keeps them until a deploy
// invalidates. Terrain tiles change only when tools/terrain_colorado.py rebuilds them.
const cacheControl = (key: string) => key.startsWith("tiles/")
    ? "public, max-age=604800"
    : "public, max-age=0, must-revalidate, s-maxage=31536000";

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
    let i = 0;
    await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) await fn(items[i++]); }));
}

// Upload new and changed files, delete ones no longer in the site. Returns how many keys changed.
export async function syncSite(bucket: string, files: SiteFile[]): Promise<number> {
    const s3 = new S3Client({});
    const remote = new Map<string, string>();
    let token: string | undefined;
    do {
        const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
        for (const o of page.Contents ?? []) remote.set(o.Key!, (o.ETag ?? "").replaceAll('"', ""));
        token = page.NextContinuationToken;
    } while (token);

    const changed = files.filter(f => remote.get(f.key) !== f.md5);
    const local = new Set(files.map(f => f.key));
    const stale = [...remote.keys()].filter(k => !local.has(k));

    await pool(changed, 16, async f => {
        await s3.send(new PutObjectCommand({
            Bucket: bucket, Key: f.key, Body: fs.readFileSync(f.file),
            ContentType: contentType(f.key), CacheControl: cacheControl(f.key),
        }));
    });
    for (let i = 0; i < stale.length; i += 1000) {
        await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: stale.slice(i, i + 1000).map(Key => ({ Key })) } }));
    }
    console.log(`Site files: ${files.length} total, ${changed.length} uploaded, ${stale.length} deleted`);
    return changed.length + stale.length;
}

export async function invalidate(distributionId: string) {
    const cf = new CloudFrontClient({});
    await cf.send(new CreateInvalidationCommand({
        DistributionId: distributionId,
        InvalidationBatch: { CallerReference: `deploy-${Date.now()}`, Paths: { Quantity: 1, Items: ["/*"] } },
    }));
}
