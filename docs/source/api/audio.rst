.. meta::
   :description: InferencePort audio API: text to speech, transcription, voice changer, voice isolation, stem separation, dubbing and sound effects.

Audio API
=========

All audio endpoints are under ``https://api.inferenceport.ai/v1/audio`` and
bill your wallet at the model's rate. List models with
``GET /v1/audio/models``.

.. list-table::
   :widths: 40 34 26
   :header-rows: 1

   * - Endpoint
     - Does
     - Default model
   * - ``POST /speech``
     - Text to speech
     - ``openai-tts-1``
   * - ``POST /speech/with-timestamps``
     - Speech with timing data
     - ``elevenlabs-eleven-v3``
   * - ``POST /transcriptions``
     - Speech to text
     - ``whisper-large-v3``
   * - ``POST /voice-changer``
     - Speech to speech
     - ``elevenlabs-eleven-multilingual-sts-v2``
   * - ``POST /voice-isolator``
     - Remove background noise
     - ``elevenlabs-voice-isolator``
   * - ``POST /stem-separation``
     - Split into stems (ZIP)
     - ``elevenlabs-stem-separation``
   * - ``POST /generations``
     - Sound effects and music
     - Set by the service
   * - ``POST /dubbing``
     - Dub a recording (job)
     - Seed Audio

Text to speech
--------------

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/audio/speech \
     -H "Authorization: Bearer $IP_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{"model": "openai-tts-1", "input": "Your order has shipped."}' \
     --output speech.mp3

``input`` is required. Which other fields apply, such as voice, format or
reference audio, depends on the model.

To get a link instead of audio bytes, send ``"response_format": "url"``. See
:doc:`media-links`.

Transcription
-------------

Send the recording as multipart form data, up to 50 MB:

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/audio/transcriptions \
     -H "Authorization: Bearer $IP_API_KEY" \
     -F model=whisper-large-v3 \
     -F file=@meeting.mp3

The voice changer, isolator and stem separation endpoints take a ``file`` the
same way. For live audio, use the :doc:`Realtime API <realtime-api>`.

Sound effects and music
-----------------------

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/audio/generations \
     -H "Authorization: Bearer $IP_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{"prompt": "Soft rain and distant thunder", "duration_seconds": 10}' \
     --output rain.mp3

Audio jobs
----------

Longer work, such as dubbing, returns a job. Poll
``GET /v1/audio/jobs/{job_id}``: it answers ``202`` while the job runs and
``200`` when it has completed or failed.


For signed callbacks on supported P2G audio requests, see :doc:`media-webhooks`.
