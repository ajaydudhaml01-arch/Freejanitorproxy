import { createNodeHandler } from "../../../src/node-adapter.mjs";

const handler = createNodeHandler(process.env);

// Vercel reads this for the Node runtime. 60 seconds is the Hobby maximum;
// raise it to 300 if you are on Pro and need very long roleplay replies.
export const config = {
    maxDuration: 60
};

export default handler;
