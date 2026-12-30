.. meta::
   :description: Use OpenAI Chat Completions, OpenAI Responses or Anthropic Messages clients with InferencePort, with one key and the same models.

Responses and Messages protocols
================================

The same models and key work with three text protocols, so you can keep the
SDK or coding agent you already use.

.. list-table::
   :widths: 34 66
   :header-rows: 1

   * - Endpoint
     - Credential
   * - ``POST /v1/chat/completions``
     - ``Authorization: Bearer``
   * - ``POST /v1/responses``
     - ``Authorization: Bearer``
   * - ``POST /v1/messages``
     - ``x-api-key`` or ``Authorization: Bearer``

Base URL for OpenAI clients: ``https://api.inferenceport.ai/v1``. Base URL for
Anthropic clients: ``https://api.inferenceport.ai``.

OpenAI Responses
----------------

.. code-block:: python

   import os
   from openai import OpenAI

   client = OpenAI(
       api_key=os.environ["IP_API_KEY"],
       base_url="https://api.inferenceport.ai/v1",
   )
   response = client.responses.create(model="ipai-3-flash", input="Hello", store=False)
   print(response.output_text)

Anthropic Messages
------------------

.. code-block:: python

   import os
   import anthropic

   client = anthropic.Anthropic(
       api_key=os.environ["IP_API_KEY"],
       base_url="https://api.inferenceport.ai",
   )
   message = client.messages.create(
       model="lightning",
       max_tokens=256,
       messages=[{"role": "user", "content": "Hello"}],
   )
   print(message.content[0].text)

What is supported
-----------------

* Streaming with ``stream: true``.
* Function tools that your client runs, including custom and namespaced tools.
* Send the conversation history on every turn.

These adapters are stateless. Stored responses, ``previous_response_id``,
background runs, server-side compaction and tools hosted by the provider are
not supported. Image, audio and document blocks placed where text is expected
are replaced with a short placeholder rather than sent to the model.
