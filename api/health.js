import { createNodeHandler } from "../../src/node-adapter.mjs";

const handler = createNodeHandler(process.env);

export const config = {
    maxDuration: 30
};

export default handler;
