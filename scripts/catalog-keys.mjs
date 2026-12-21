#!/usr/bin/env node
/**
 * Keys and signatures for the model catalog (Ed25519). The private key never goes in the repository.
 *
 *   node scripts/catalog-keys.mjs gen                       prints a new key pair (base64, DER)
 *   CATALOG_PRIVATE_KEY=<private> node scripts/catalog-keys.mjs sign catalog/catalog.json
 *                                                           writes catalog/catalog.json.sig
 *   CATALOG_PUBLIC_KEY=<public>  node scripts/catalog-keys.mjs verify catalog/catalog.json
 *
 * Put the public key in `BUILT_IN_CATALOG_KEY` (api/src/providers/catalog-file.ts), or set CATALOG_PUBLIC_KEY on the server.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [cmd, file] = process.argv.slice(2);
const b64 = (buf) => Buffer.from(buf).toString("base64");

if (cmd === "gen") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  console.log(`CATALOG_PUBLIC_KEY=${b64(publicKey.export({ type: "spki", format: "der" }))}`);
  console.log(`CATALOG_PRIVATE_KEY=${b64(privateKey.export({ type: "pkcs8", format: "der" }))}`);
  console.error("Keep the private key secret. Only the public key goes in the app.");
} else if (cmd === "sign" && file) {
  const key = createPrivateKey({ key: Buffer.from(process.env.CATALOG_PRIVATE_KEY ?? "", "base64"), format: "der", type: "pkcs8" });
  writeFileSync(`${file}.sig`, b64(sign(null, readFileSync(file), key)) + "\n");
  console.log(`Wrote ${file}.sig`);
} else if (cmd === "verify" && file) {
  const key = createPublicKey({ key: Buffer.from(process.env.CATALOG_PUBLIC_KEY ?? "", "base64"), format: "der", type: "spki" });
  const ok = verify(null, readFileSync(file), key, Buffer.from(readFileSync(`${file}.sig`, "utf8").trim(), "base64"));
  console.log(ok ? "Signature is valid" : "Signature does NOT match");
  process.exit(ok ? 0 : 1);
} else {
  console.error("Usage: node scripts/catalog-keys.mjs gen | sign <file> | verify <file>");
  process.exit(2);
}
