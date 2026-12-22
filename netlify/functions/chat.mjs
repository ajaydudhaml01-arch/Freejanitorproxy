import { handleRequest } from "../../src/core.mjs";
import { loadConfig } from "../../src/config.mjs";

const config = loadConfig(process.env);

export default async function handler(request) {
    return handleRequest(request, config);
}
