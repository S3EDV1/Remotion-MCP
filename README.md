# Remotion-MCP

Foundation: Remotion renders a video from a timeline JSON. Templates for 9:16, 16:9, 1:1, 4:5. Arabic/RTL ready.
Public repo: never commit secrets.

    npm install
    node scripts/render.mjs timelines/instinct-ar.json 9x16 out/video.mp4

Rendering also runs on GitHub Actions (workflow_dispatch and push) and uploads the mp4 as an artifact.
Arabic rule: never split text into letters or add letter-spacing. Animate whole lines or words.
