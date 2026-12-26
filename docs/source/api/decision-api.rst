.. meta::
   :description: InferencePort Decision API: answer typed choice, noul and score questions with probabilities via POST /v1/systemone.

Decision models / System One API
================================

``POST /v1/systemone`` evaluates typed questions against text or JSON state and
returns answers with probabilities. Use it to route, classify and score without
parsing free text. Decision calls are billed to your wallet; authenticate with
an :doc:`API key or session token <../get-started/authentication>`.

Quick start
-----------

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/systemone \
     -H "Authorization: Bearer $IP_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "model": "microsoft/decision-1",
       "state": "I was charged twice. Please refund me.",
       "questions": {
         "team": {
           "type": "choice",
           "instructions": "Which team should handle this request?",
           "criteria": {
             "billing": "Charges, invoices and refunds",
             "support": "How-to and account questions"
           }
         },
         "refund": {
           "type": "noul",
           "instructions": "Is the customer requesting a refund?"
         }
       }
     }'

Question types
--------------

* ``choice``: instructions and a named map of criteria. The answer includes the
  selected choice and probabilities.
* ``noul``: instructions, with optional true/false criteria. The answer is a
  value from zero to one.
* ``score``: instructions and an ordered list of criteria, for example
  ``["Minor", "Major", "Critical"]``.

Limits
------

* ``state`` is non-empty text, a JSON object or a JSON array.
* 1 to 64 named questions; 2 to 64 criteria for ``choice`` and ``score``.
* State and questions together may not exceed 1 MB.
* Image, video and asset inputs are rejected.
* Streaming is not supported.

The default model is ``microsoft/decision-1``.

Response
--------

The response holds an ``answers`` object with one entry per question, which may
be an error for that question alone. ``model`` is the InferencePort model ID.
``usage.input_tokens`` and ``usage.payg_credits_charged`` report metering, and
the ``X-Payg-Credits-Charged`` header carries the charge.

Models and pricing
------------------

``GET /v1/decision/models`` lists the current decision models and their rates.
They also appear in ``GET /v1/models`` with ``type: "decision"``. Decision
models can't be used for chat completions or back a managed agent.

Calls are billed per input token; there is no output-token charge. Charges are
rounded to 0.0001 credits, and failed or incomplete answers are not charged.
A small minimum balance, 0.01 credits by default, is required. Organization
model policies match the model ID, and the modality is ``decision``.

Status codes: ``400`` or ``413`` for invalid requests, ``404`` unknown model,
``403`` policy denial, ``402`` insufficient credits, ``502`` or ``503`` provider
failure.

From a terminal
---------------

.. code-block:: console

   $ ipx p2g models --type decision
   $ ipx p2g prices --type decision
   $ ipx p2g decision 'Please refund me' --questions questions.json --json
   $ cat request.json | ipx p2g decision --file - --json

``request.json`` holds the full ``model``, ``state`` and ``questions`` request;
``questions.json`` holds only the named questions object. In the console, open
**Playground → Decisions**.
