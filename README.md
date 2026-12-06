# HomeWatch AI · talk to your camera footage

Security cameras record all day and nobody watches. HomeWatch AI watches for you: it logs what it sees every few seconds, lets you **talk to it (or type)** about anything the camera saw, and sends **plain-English alerts** that fire only when something genuinely new happens.

> "Did anyone come to the door after 3?" · "How long was the package there?" · "Tell me if the garage door is left open."

## How it works
```
Live demo camera (CAM 01 · Front porch, also reachable as rtsp://demo.homewatch.ai/front-porch)
or a recording (sample or upload)
  → 1 frame every N seconds, captured in the browser as the feed plays (live) or by scanning the file (recording)
  → Vision step: Groq vision model describes the frame (people, objects, doors)        [fixed step]
  → Timeline log (in your browser)
      ├─ Alert engine agent: checks your rules against each new frame, looks at recent
      │   frames and past alerts first, so it doesn't repeat itself                     [agent]
      ├─ Chat agent: answers spoken or typed questions by searching the log
      │   (keyword + time search, duration spans, alert history), can add alert rules   [agent]
      └─ Validation agent: re-examines the actual frames behind an answer or alert;
          suppresses an alert it disagrees with, or triggers one corrected answer       [agent]
```
- **3 agents**, each with its own tool-calling loop (`lib/agents.js`); the tools are plain code over the frame log (`lib/timeline.js`).
- **Voice:** tap the mic, speak, and it answers out loud (browser speech, free). Typing works too.
- **Privacy:** the video stays in the browser. Only the sampled frames are sent to the AI to be described.

## Stack (all free)
Next.js 16 · React 19 · Groq (vision `qwen/qwen3.6-27b`, text `openai/gpt-oss-120b`) · browser speech · Vercel Hobby

## Run it
1. Vercel → import this repo → Settings → Environment Variables → `GROQ_API_KEY` → Redeploy. Turn off Deployment Protection > Vercel Authentication so others can open it.
2. Open the site → **CAM 01 · Front porch (demo camera)** starts watching live. Alerts pop up (and are read aloud) as things happen; talk or type to the assistant any time.
3. More clips: `public/samples/` (see the README there).

Local: `npm install && npm run dev` · Tests: `npm test`

## Live home cameras (next)
RTSP cameras sit on your home Wi-Fi, so a website can't reach them. The next step is a small **HomeWatch Bridge** that runs on a computer at home, pulls a frame every few seconds from the camera, and feeds the same agents. For testing without a camera, a sample clip can be streamed as RTSP with MediaMTX.

## Free-tier note
Groq's free vision tier only accepts an image every several seconds, so:
- **The demo camera** plays back descriptions the same vision AI wrote for the Front porch clip ahead of time (`public/samples/front-porch.frames.json`), in sync with the video. Alerts, conversation and the checker still run live. This keeps the demo reliable without paid quota.
- **Uploaded videos and other cameras** are described live, with small 384 px frames, and the app waits as long as Groq asks when it is busy. Short clips (1 to 5 minutes) work best on the free tier.
