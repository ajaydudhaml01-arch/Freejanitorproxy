import { createNodeHandler } from "../../../src/node-adapter.mjs";

const handler = createNodeHandler(process.env);

export const config = {
    maxDuration: 60
};

export default handler;
