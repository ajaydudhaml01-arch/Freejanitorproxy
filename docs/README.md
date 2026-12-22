# FreeProxy documentation

FreeProxy is an OpenAI-compatible proxy for JanitorAI (and any other client
that speaks `/v1/chat/completions`), provided by **SAMMAAX**
([JanitorAI profile](https://janitorai.com/profiles/af70bb4b-7cc9-4150-be06-3ddb6e31e4a4_profile-of-sammaax)). It forwards to any OpenAI-compatible
upstream: the local OpenCode adapter, Gemini, OpenRouter, TokenReply, Ollama,
or a paid OpenCode key.

| Document | What it covers |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How a request flows, the file map, the local adapter, design limits |
| [DEPLOY.md](DEPLOY.md) | Every deployment target and the full environment reference |
| [MOBILE.md](MOBILE.md) | Running the whole stack on an Android phone with Termux |

Start with the root [README](../README.md) for the quick start, then pick the
document that matches where you want to run it.
