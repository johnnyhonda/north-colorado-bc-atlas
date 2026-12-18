// north-colorado-bc-atlas.johnnyhonda.com: the static site in a private S3 bucket and the worker as a
// Lambda, both behind one CloudFront distribution, plus the nightly EventBridge schedule.
// Pulumi program for the north-colorado-bc-atlas project, run through the Automation API (infra/cli.ts).
// Site files are not Pulumi resources (there are ~800, mostly terrain tiles): infra/sync.ts uploads them.
import * as fs from "node:fs";
import * as path from "node:path";
import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import { buildDir, config } from "./config";

export interface SiteOptions {
    // false takes the site offline (CloudFront, certificate, DNS, Lambda, schedule); both buckets stay.
    enabled: boolean;
    // Hash of the site files, stamped into sw.js so phones fetch a new offline copy after each deploy.
    siteVersion: string;
}

const { domain, hostedZoneId } = config;
const name = config.project;

const MANAGED = {
    cachingOptimized: "658327ea-f89d-4fab-a63d-7e88639e58f6",
    securityHeaders: "67f7725c-6f97-4210-82d7-5512b31e9d03",       // HSTS etc.
    allViewerExceptHost: "b689b0a8-53d0-40ab-baf2-68738e2966ac",   // required for a Lambda function URL origin
};

function privateBucket(id: string, bucket: string) {
    // protect: the data bucket holds the scorecard history, which can't be rebuilt
    const b = new aws.s3.Bucket(id, { bucket }, { protect: true });
    new aws.s3.BucketPublicAccessBlock(`${id}-public-access-block`, {
        bucket: b.id, blockPublicAcls: true, blockPublicPolicy: true, ignorePublicAcls: true, restrictPublicBuckets: true,
    });
    new aws.s3.BucketOwnershipControls(`${id}-ownership`, { bucket: b.id, rule: { objectOwnership: "BucketOwnerEnforced" } });
    new aws.s3.BucketServerSideEncryptionConfiguration(`${id}-encryption`, {
        bucket: b.id, rules: [{ applyServerSideEncryptionByDefault: { sseAlgorithm: "AES256" } }],
    });
    return b;
}

export function siteProgram({ enabled, siteVersion }: SiteOptions) {
    return async () => {
        const site = privateBucket("site-bucket", config.siteBucket);
        const data = privateBucket("data-bucket", config.dataBucket);
        // The data bucket keeps 30 days of overwritten versions, in case a bad nightly run spoils a record
        new aws.s3.BucketVersioning("data-bucket-versioning", { bucket: data.id, versioningConfiguration: { status: "Enabled" } });
        new aws.s3.BucketLifecycleConfiguration("data-bucket-lifecycle", {
            bucket: data.id,
            rules: [{ id: "expire-old-versions", status: "Enabled", filter: { prefix: "" }, noncurrentVersionExpiration: { noncurrentDays: 30 } }],
        });
        if (!enabled) return { siteBucket: site.id, dataBucket: data.id };
        return { siteBucket: site.id, dataBucket: data.id, ...createSite(site, data, siteVersion) };
    };
}

function createSite(site: aws.s3.Bucket, data: aws.s3.Bucket, siteVersion: string) {
    // ---------- Lambda (the worker) ----------
    const role = new aws.iam.Role("lambda-role", {
        name: `${name}-lambda`,
        assumeRolePolicy: aws.iam.assumeRolePolicyForPrincipal({ Service: "lambda.amazonaws.com" }),
    });
    new aws.iam.RolePolicyAttachment("lambda-logs", { role: role.name, policyArn: aws.iam.ManagedPolicy.AWSLambdaBasicExecutionRole });
    // Only the kv/ objects of the data bucket
    new aws.iam.RolePolicy("lambda-data", {
        role: role.id,
        policy: pulumi.jsonStringify({
            Version: "2012-10-17",
            Statement: [
                { Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject"], Resource: pulumi.interpolate`${data.arn}/kv/*` },
                { Effect: "Allow", Action: "s3:ListBucket", Resource: data.arn, Condition: { StringLike: { "s3:prefix": ["kv/*"] } } },
            ],
        }),
    });
    const logGroup = new aws.cloudwatch.LogGroup("lambda-logs-group", { name: `/aws/lambda/${name}`, retentionInDays: 30 });

    const fn = new aws.lambda.Function("worker", {
        name,
        description: "north-colorado-bc-atlas worker: /api, /photo, sw.js and the nightly scorecard run",
        runtime: aws.lambda.Runtime.NodeJS22dX,
        architectures: ["arm64"],
        handler: "index.handler",
        code: new pulumi.asset.FileArchive(buildDir),
        role: role.arn,
        memorySize: 1024,
        timeout: 300, // the nightly run waits on SNOTEL, NWS and Open-Meteo (up to 60 s each)
        environment: { variables: { DATA_BUCKET: data.bucket, SITE_HOST: domain, SITE_VERSION: siteVersion } },
        loggingConfig: { logFormat: "Text", logGroup: logGroup.name },
    });

    // Only CloudFront can call the URL: AWS_IAM auth, signed by the distribution's origin access control
    const fnUrl = new aws.lambda.FunctionUrl("worker-url", { functionName: fn.name, authorizationType: "AWS_IAM" });

    // Nightly run at 12:30 UTC
    const rule = new aws.cloudwatch.EventRule("nightly", { name: `${name}-nightly`, scheduleExpression: config.nightlyCron });
    new aws.cloudwatch.EventTarget("nightly-target", { rule: rule.name, arn: fn.arn });
    new aws.lambda.Permission("nightly-invoke", {
        function: fn.name, action: "lambda:InvokeFunction", principal: "events.amazonaws.com", sourceArn: rule.arn,
    });

    // ---------- certificate ----------
    const certificate = new aws.acm.Certificate("certificate", { domainName: domain, validationMethod: "DNS" });
    const option = certificate.domainValidationOptions[0];
    const validationRecord = new aws.route53.Record("certificate-validation", {
        zoneId: hostedZoneId,
        name: option.resourceRecordName,
        type: option.resourceRecordType,
        records: [option.resourceRecordValue],
        ttl: 300,
        allowOverwrite: true,
    });
    const validation = new aws.acm.CertificateValidation("certificate-validation", {
        certificateArn: certificate.arn,
        validationRecordFqdns: [validationRecord.fqdn],
    });

    // ---------- CloudFront ----------
    const s3Oac = new aws.cloudfront.OriginAccessControl("s3-oac", {
        name: `${name}-s3`, originAccessControlOriginType: "s3", signingBehavior: "always", signingProtocol: "sigv4",
    });
    const lambdaOac = new aws.cloudfront.OriginAccessControl("lambda-oac", {
        name: `${name}-lambda`, originAccessControlOriginType: "lambda", signingBehavior: "always", signingProtocol: "sigv4",
    });

    // /resorts -> /resorts.html, / -> /index.html (Cloudflare's asset server did this)
    const viewerRequest = new aws.cloudfront.Function("viewer-request", {
        name: `${name}-viewer-request`,
        runtime: "cloudfront-js-2.0",
        comment: "Extensionless page URLs -> .html",
        publish: true,
        code: fs.readFileSync(path.join(__dirname, "viewer-request.js"), "utf8"),
    });

    // /api answers set their own Cache-Control (e.g. 30 min for avalanche data); CloudFront follows it,
    // keyed on the full query string (lat/lon, day, r)
    const apiCache = new aws.cloudfront.CachePolicy("api-cache", {
        name: `${name}-api`,
        minTtl: 0, defaultTtl: 0, maxTtl: 31536000,
        parametersInCacheKeyAndForwardedToOrigin: {
            enableAcceptEncodingGzip: true, enableAcceptEncodingBrotli: true,
            queryStringsConfig: { queryStringBehavior: "all" },
            headersConfig: { headerBehavior: "none" },
            cookiesConfig: { cookieBehavior: "none" },
        },
    });

    const lambdaBehavior = (pathPattern: string) => ({
        pathPattern,
        targetOriginId: "lambda",
        viewerProtocolPolicy: "redirect-to-https",
        allowedMethods: ["GET", "HEAD", "OPTIONS"], // no POST: /api/run can't be reached from outside
        cachedMethods: ["GET", "HEAD"],
        compress: true,
        cachePolicyId: apiCache.id,
        originRequestPolicyId: MANAGED.allViewerExceptHost,
        responseHeadersPolicyId: MANAGED.securityHeaders,
    });

    const distribution = new aws.cloudfront.Distribution("distribution", {
        enabled: true,
        comment: domain,
        aliases: [domain],
        httpVersion: "http2and3",
        isIpv6Enabled: true,
        priceClass: "PriceClass_100",
        defaultRootObject: "index.html",
        viewerCertificate: { acmCertificateArn: validation.certificateArn, sslSupportMethod: "sni-only", minimumProtocolVersion: "TLSv1.2_2021" },
        origins: [
            { originId: "s3", domainName: site.bucketRegionalDomainName, originAccessControlId: s3Oac.id },
            {
                originId: "lambda",
                domainName: fnUrl.functionUrl.apply(u => new URL(u).host),
                originAccessControlId: lambdaOac.id,
                customOriginConfig: { httpPort: 80, httpsPort: 443, originProtocolPolicy: "https-only", originSslProtocols: ["TLSv1.2"], originReadTimeout: 30 },
            },
        ],
        defaultCacheBehavior: {
            targetOriginId: "s3",
            viewerProtocolPolicy: "redirect-to-https",
            allowedMethods: ["GET", "HEAD"],
            cachedMethods: ["GET", "HEAD"],
            compress: true,
            cachePolicyId: MANAGED.cachingOptimized,
            responseHeadersPolicyId: MANAGED.securityHeaders,
            functionAssociations: [{ eventType: "viewer-request", functionArn: viewerRequest.arn }],
        },
        orderedCacheBehaviors: ["/api/*", "/photo/*", "/sw.js"].map(lambdaBehavior),
        // S3 answers 403 for a missing key under OAC
        customErrorResponses: [{ errorCode: 403, responseCode: 404, responsePagePath: "/index.html", errorCachingMinTtl: 60 }],
        restrictions: { geoRestriction: { restrictionType: "none" } },
    });

    // Lambda accepts the URL call only from this distribution (both permissions are required for OAC)
    new aws.lambda.Permission("cloudfront-invoke-url", {
        function: fn.name, action: "lambda:InvokeFunctionUrl", principal: "cloudfront.amazonaws.com",
        sourceArn: distribution.arn, functionUrlAuthType: "AWS_IAM",
    });
    new aws.lambda.Permission("cloudfront-invoke", {
        function: fn.name, action: "lambda:InvokeFunction", principal: "cloudfront.amazonaws.com",
        sourceArn: distribution.arn, invokedViaFunctionUrl: true,
    });

    new aws.s3.BucketPolicy("site-bucket-policy", {
        bucket: site.id,
        policy: aws.iam.getPolicyDocumentOutput({
            statements: [{
                sid: "AllowCloudFrontRead",
                principals: [{ type: "Service", identifiers: ["cloudfront.amazonaws.com"] }],
                actions: ["s3:GetObject"],
                resources: [pulumi.interpolate`${site.arn}/*`],
                conditions: [{ test: "StringEquals", variable: "AWS:SourceArn", values: [distribution.arn] }],
            }],
        }).json,
    });

    for (const type of ["A", "AAAA"]) {
        new aws.route53.Record(`dns-${type}`, {
            zoneId: hostedZoneId,
            name: domain,
            type,
            aliases: [{ name: distribution.domainName, zoneId: distribution.hostedZoneId, evaluateTargetHealth: false }],
        });
    }

    return { distributionId: distribution.id, functionName: fn.name };
}
