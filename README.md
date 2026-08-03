# imagen

A small web app for generating images. It talks to three providers:

- **cli-proxy**, an OpenAI-compatible endpoint
- **Melious AI**, official Melious API (`https://api.melious.ai`)
- **Sogni AI**, the Sogni Supernet

Pick a provider and model, write a prompt, generate. There's also an edit mode that lets you add one or more reference images, so you can do things like "the person in image 1 wearing the clothes in image 2".

## Setup

Put your keys in `.env`:

```env
CLI_PROXY_API_KEY=your-token
MELIOUS_API_KEY=your-melious-key
SOGNI_API_KEY=your-sogni-key
```

## Run

```sh
npm install
node server.js
```

Open http://localhost:4000. Override the port with `PORT=5000 node server.js`.

## How it works

The server keeps your API keys out of the browser. It exposes a few endpoints that map to each provider:

- cli-proxy: `POST /v1/images/generations` and `POST /v1/images/edits`
- Melious AI: `POST /v1/images/generations` via `https://api.melious.ai`
- Sogni: image projects via `@sogni-ai/sogni-client`, results come back as URLs

Model lists are fetched from each provider, so new models show up automatically.
