/**
 * dynamo-bucket.js
 * Zero-dependency AWS DynamoDB (SigV4 via Web Crypto API) drop-in shim
 * implementing the { get, put, delete, list } interface expected by createR2EntryStore().
 *
 * Key mapping:
 *   "entries/<tenantId>/<YYYY-MM-DD>.json"
 *     -> pk: "entries/<tenantId>" (String)
 *     -> sk: "<YYYY-MM-DD>"       (String)
 *     -> data: "<JSON string>"    (String)
 */

const enc = new TextEncoder();

async function sha256Hex(message) {
  const buf = typeof message === "string" ? enc.encode(message) : message;
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacRaw(keyBytes, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return new Uint8Array(sig);
}

async function getSigningKey(secretKey, dateStamp, region, service) {
  const kDate = await hmacRaw(enc.encode("AWS4" + secretKey), dateStamp);
  const kRegion = await hmacRaw(kDate, region);
  const kService = await hmacRaw(kRegion, service);
  return hmacRaw(kService, "aws4_request");
}

function parseEntryKey(key) {
  const m = String(key || "").match(/^(entries\/[^/]+)\/(\d{4}-\d{2}-\d{2})\.json$/);
  if (m) return { pk: m[1], sk: m[2] };
  const s = String(key || "");
  const slash = s.lastIndexOf("/");
  if (slash > 0) return { pk: s.slice(0, slash), sk: s.slice(slash + 1) };
  return { pk: s, sk: "default" };
}

function createDynamoBucket(env) {
  const accessKeyId = String(env?.AWS_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = String(env?.AWS_SECRET_ACCESS_KEY || "").trim();
  const region = String(env?.AWS_REGION || "ap-southeast-2").trim();
  const tableName = String(env?.DYNAMO_TABLE || "tokozie-entri").trim();

  if (!accessKeyId || !secretAccessKey || !region || !tableName) {
    return null;
  }

  const service = "dynamodb";
  const host = `dynamodb.${region}.amazonaws.com`;
  const endpoint = `https://${host}/`;

  async function callDdb(target, payload) {
    const body = JSON.stringify(payload);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = await sha256Hex(body);

    const canonicalHeaders =
      `content-type:application/x-amz-json-1.0\n` +
      `host:${host}\n` +
      `x-amz-content-sha256:${payloadHash}\n` +
      `x-amz-date:${amzDate}\n` +
      `x-amz-target:${target}\n`;
    const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date;x-amz-target";
    const canonicalRequest = [
      "POST",
      "/",
      "",
      canonicalHeaders,
      signedHeaders,
      payloadHash
    ].join("\n");

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      await sha256Hex(canonicalRequest)
    ].join("\n");

    const signingKey = await getSigningKey(secretAccessKey, dateStamp, region, service);
    const sigBytes = await hmacRaw(signingKey, stringToSign);
    const signature = [...sigBytes].map((b) => b.toString(16).padStart(2, "0")).join("");

    const authorization =
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.0",
        "X-Amz-Target": target,
        "X-Amz-Date": amzDate,
        "X-Amz-Content-Sha256": payloadHash,
        Authorization: authorization
      },
      body
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`DynamoDB ${target} HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }
    return res.json();
  }

  return {
    async get(key) {
      const { pk, sk } = parseEntryKey(key);
      const res = await callDdb("DynamoDB_20120810.GetItem", {
        TableName: tableName,
        Key: {
          pk: { S: pk },
          sk: { S: sk }
        }
      });
      const dataStr = res?.Item?.data?.S;
      if (dataStr === undefined) return null;
      return {
        async text() {
          return dataStr;
        }
      };
    },

    async put(key, value) {
      const { pk, sk } = parseEntryKey(key);
      const dataStr = typeof value === "string" ? value : String(value ?? "");
      await callDdb("DynamoDB_20120810.PutItem", {
        TableName: tableName,
        Item: {
          pk: { S: pk },
          sk: { S: sk },
          data: { S: dataStr },
          updated_at: { S: new Date().toISOString() }
        }
      });
    },

    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        const { pk, sk } = parseEntryKey(k);
        await callDdb("DynamoDB_20120810.DeleteItem", {
          TableName: tableName,
          Key: {
            pk: { S: pk },
            sk: { S: sk }
          }
        });
      }
    },

    async list({ prefix = "", cursor, limit = 1000 } = {}) {
      const pk = String(prefix || "").replace(/\/+$/, "");
      const payload = {
        TableName: tableName,
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: {
          ":pk": { S: pk }
        },
        ProjectionExpression: "pk, sk",
        Limit: Math.min(Number(limit) || 1000, 1000)
      };
      if (cursor) {
        try {
          payload.ExclusiveStartKey = JSON.parse(cursor);
        } catch {}
      }
      const res = await callDdb("DynamoDB_20120810.Query", payload);
      const items = Array.isArray(res?.Items) ? res.Items : [];
      const objects = items
        .map((it) => {
          const itemPk = it?.pk?.S || pk;
          const itemSk = it?.sk?.S || "";
          if (!itemSk) return null;
          return { key: `${itemPk}/${itemSk}.json` };
        })
        .filter(Boolean);
      const truncated = Boolean(res?.LastEvaluatedKey);
      return {
        objects,
        truncated,
        cursor: truncated ? JSON.stringify(res.LastEvaluatedKey) : undefined
      };
    }
  };
}

module.exports = { createDynamoBucket };
