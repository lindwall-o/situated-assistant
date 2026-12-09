import asyncio
import os
from datetime import datetime
from pathlib import Path

import cv2
import sounddevice as sd
from dotenv import load_dotenv
from google import genai
from google.genai import types

load_dotenv(".env")

MODEL = "gemini-4-live"
CAMERA_INDEX = 0
VIDEO_FPS = 1
INPUT_RATE = 16000
OUTPUT_RATE = 24000
AUDIO_CHUNK = 1024
MICROPHONE_ENABLED = False

SYSTEM_PROMPT = Path("prompts/system.txt").read_text()

client = genai.Client(
    api_key=os.environ["GEMINI_API_KEY"],
    http_options={"api_version": "v1alpha"},
)

config = types.LiveConnectConfig(
    response_modalities=["AUDIO"],
    system_instruction=SYSTEM_PROMPT,
    proactivity=types.ProactivityConfig(
        proactive_audio=True,
        proactive_video=True,
    ),
    input_audio_transcription=types.AudioTranscriptionConfig(),
    output_audio_transcription=types.AudioTranscriptionConfig(),
)

Path("logs").mkdir(exist_ok=True)

log_path = Path("logs") / (
    datetime.now().strftime("%Y-%m-%d_%H-%M-%S") + ".txt"
)


def log(message):
    timestamp = datetime.now().isoformat(timespec="milliseconds")
    line = f"[{timestamp}] {message}"
    print(line, flush=True)

    with log_path.open("a") as f:
        f.write(line + "\n")


async def send_video(session, camera):
    loop = asyncio.get_running_loop()
    next_frame = 0

    while True:
        success, frame = camera.read()

        if not success:
            raise RuntimeError("Camera capture failed")

        cv2.imshow("Gemini Live - press Q to quit", frame)

        if cv2.waitKey(1) & 0xFF == ord("q"):
            return

        now = loop.time()

        if now >= next_frame:
            height, width = frame.shape[:2]

            if width > 1024:
                frame = cv2.resize(
                    frame,
                    (1024, int(height * 1024 / width)),
                )

            success, jpeg = cv2.imencode(
                ".jpg",
                frame,
                [cv2.IMWRITE_JPEG_QUALITY, 85],
            )

            if success:
                await session.send_realtime_input(
                    video=types.Blob(
                        data=jpeg.tobytes(),
                        mime_type="image/jpeg",
                    )
                )

            next_frame = now + 1 / VIDEO_FPS

        await asyncio.sleep(0.02)


async def send_audio(session, microphone):
    while True:
        data, overflow = await asyncio.to_thread(
            microphone.read, AUDIO_CHUNK
        )

        await session.send_realtime_input(
            audio=types.Blob(
                data=bytes(data),
                mime_type="audio/pcm;rate=16000",
            )
        )


async def send_silence(session):
    silence = bytes(AUDIO_CHUNK * 2)

    while True:
        await session.send_realtime_input(
            audio=types.Blob(
                data=silence,
                mime_type="audio/pcm;rate=16000",
            )
        )
        await asyncio.sleep(AUDIO_CHUNK / INPUT_RATE)


async def receive_responses(session, audio_queue):
    while True:
        async for response in session.receive():
            content = response.server_content

            if content is None:
                continue

            if content.interrupted:
                log("Gemini interrupted")

                while not audio_queue.empty():
                    audio_queue.get_nowait()

            if content.input_transcription:
                log(
                    "USER: "
                    + (content.input_transcription.text or "")
                )

            if content.output_transcription:
                log(
                    "GEMINI: "
                    + (content.output_transcription.text or "")
                )

            if content.model_turn:
                for part in content.model_turn.parts or []:
                    if part.inline_data and part.inline_data.data:
                        await audio_queue.put(part.inline_data.data)

            if content.turn_complete:
                log("Gemini turn completed")


async def play_audio(speaker, audio_queue):
    while True:
        data = await audio_queue.get()
        await asyncio.to_thread(speaker.write, data)


async def main():
    camera = cv2.VideoCapture(0, cv2.CAP_AVFOUNDATION)

    if not camera.isOpened():
        raise RuntimeError("Could not open camera")

    speaker = sd.RawOutputStream(
        samplerate=OUTPUT_RATE,
        channels=1,
        dtype="int16",
    )

    microphone = None
    audio_queue = asyncio.Queue()
    tasks = []

    try:
        speaker.start()

        if MICROPHONE_ENABLED:
            microphone = sd.RawInputStream(
                samplerate=INPUT_RATE,
                channels=1,
                dtype="int16",
                blocksize=AUDIO_CHUNK,
            )
            microphone.start()

        log(f"Connecting to {MODEL}")

        async with client.aio.live.connect(
            model=MODEL,
            config=config,
        ) as session:
            log("Connected")
            log("Proactive video enabled")
            log("Streaming started")

            tasks = [
                asyncio.create_task(send_video(session, camera)),
                asyncio.create_task(send_silence(session)),
                asyncio.create_task(
                    receive_responses(session, audio_queue)
                ),
                asyncio.create_task(
                    play_audio(speaker, audio_queue)
                ),
            ]

            if microphone is not None:
                tasks.append(
                    asyncio.create_task(
                        send_audio(session, microphone)
                    )
                )

            done, pending = await asyncio.wait(
                tasks,
                return_when=asyncio.FIRST_COMPLETED,
            )

            for task in done:
                task.result()

    finally:
        for task in tasks:
            task.cancel()

        if tasks:
            await asyncio.gather(
                *tasks, return_exceptions=True
            )

        if microphone is not None:
            microphone.stop()
            microphone.close()

        speaker.stop()
        speaker.close()

        camera.release()
        cv2.destroyAllWindows()

        log("Session ended")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
