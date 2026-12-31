const fs = require("fs");
const path = require("path");
const bs58 = require("bs58").default;
const { Uploader } = require("@irys/upload");
const { Solana } = require("@irys/upload-solana");

const EXPECTED_PAYER = "7ABYGgS26wJQhSx4NJJjhjy1ZbRSriL6pZxP7oEUUKEi";
const ROOT = path.resolve(__dirname, "..");

function decodeBase58Secret(value) {
  const bytes = bs58.decode(value);
  if (bytes.length !== 64) {
    throw new Error(
      `Expected a 64-byte Solana secret key, got ${bytes.length} bytes.`,
    );
  }
  return bytes;
}

function loadSecret(keypairPath) {
  const text = fs.readFileSync(keypairPath, "utf8").trim();
  let value = text.startsWith("SOLFLARE_KEY=")
    ? text.slice("SOLFLARE_KEY=".length).trim()
    : text;

  if (value.startsWith("[")) {
    const parsed = JSON.parse(value);
    if (parsed.length === 1 && typeof parsed[0] === "string") {
      return decodeBase58Secret(parsed[0]);
    }
    return decodeBase58Secret(bs58.encode(Uint8Array.from(parsed)));
  }

  return decodeBase58Secret(value.replace(/^["']|["']$/g, ""));
}

async function main() {
  const keypairPath =
    process.env.KEYPAIR_PATH ||
    path.join(process.env.HOME, "Developer/Solana/.keys/drm-payer.json");
  if (!fs.existsSync(keypairPath)) {
    console.error(`Missing payer keypair: ${keypairPath}`);
    process.exit(1);
  }

  const secret = loadSecret(keypairPath);
  const payer = bs58.encode(secret.subarray(32));
  if (payer !== EXPECTED_PAYER) {
    console.error(
      `Refusing to spend: key file is ${payer}, expected ${EXPECTED_PAYER}.`,
    );
    process.exit(1);
  }
  console.log("payer", payer);
  const privateKey = bs58.encode(secret);

  const irys = await Uploader(Solana)
    .withWallet(privateKey)
    .withRpc("https://api.mainnet-beta.solana.com");

  const sol = (atomic) => irys.utils.fromAtomic(atomic.toString()).toString();
  const ensureBalance = async (bytes) => {
    const price = await irys.getPrice(bytes);
    let balance = await irys.getBalance();
    console.log("bytes", bytes);
    console.log("price SOL", sol(price));
    console.log("irys balance SOL", sol(balance));
    if (balance.isLessThan(price)) {
      const missing = price.minus(balance).toFixed(0);
      console.log("funding SOL", sol(missing));
      const receipt = await irys.fund(missing);
      console.log("fund tx", receipt.id);
      balance = await irys.getBalance();
      console.log("irys balance SOL", sol(balance));
      if (balance.isLessThan(price)) {
        throw new Error("Irys balance is still below the upload price.");
      }
    }
  };

  const uploads = [
    {
      name: "icon",
      file: path.join(ROOT, "assets/icon.png"),
      type: "image/png",
    },
    {
      name: "dunes",
      file: path.join(ROOT, "assets/dunes.webp"),
      type: "image/webp",
    },
  ];

  const urls = {};
  for (const item of uploads) {
    const bytes = fs.readFileSync(item.file);
    await ensureBalance(bytes.length + 2048);
    const receipt = await irys.upload(bytes, {
      tags: [{ name: "Content-Type", value: item.type }],
    });
    urls[item.name] = `https://gateway.irys.xyz/${receipt.id}`;
    console.log(item.name, urls[item.name]);
  }

  const metadata = {
    name: "Dromedary",
    symbol: "DRM52",
    description:
      "Dromedary (DRM52) is a fixed-supply token named for the running camel. One hump, one reserve. There are 1,000,000,052 tokens, with no future mints.",
    image: urls.icon,
  };
  const metadataBytes = Buffer.from(JSON.stringify(metadata));
  await ensureBalance(metadataBytes.length + 1024);
  const meta = await irys.upload(metadataBytes, {
    tags: [{ name: "Content-Type", value: "application/json" }],
  });
  urls.metadata = `https://gateway.irys.xyz/${meta.id}`;
  console.log("metadata", urls.metadata);

  fs.writeFileSync(
    path.join(ROOT, "irys-urls.txt"),
    `icon ${urls.icon}\ndunes ${urls.dunes}\nmetadata ${urls.metadata}\n`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
