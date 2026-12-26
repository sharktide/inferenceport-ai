.. meta::
   :description: Make your first InferencePort API request with curl or the OpenAI SDK for Python and JavaScript, then stream and try other model types.

Quickstart
==========

The API is OpenAI-compatible, so existing OpenAI SDKs work once you change the
base URL and key.

1. Get an API key
-----------------

#. Sign in to the `developer console <https://console.inferenceport.ai>`__.
#. Add credits to your wallet. The Pay-to-Go API bills prepaid credits, and
   text requests need a minimum balance (see :doc:`billing`).
#. Create an API key and copy it. The secret, which starts with ``ipa_live_``,
   is shown only once.

Keep the key on your server, in an environment variable:

.. code-block:: bash

   export IP_API_KEY="ipa_live_..."

2. Send a request
-----------------

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/chat/completions \
     -H "Authorization: Bearer $IP_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "model": "lightning",
       "messages": [{"role": "user", "content": "Hello!"}]
     }'

``lightning`` is the automatic router: it picks a suitable model for each
request. To choose one yourself, see :doc:`../api/models`.

3. Use an SDK
-------------

Python:

.. code-block:: python

   import os
   from openai import OpenAI

   client = OpenAI(
       api_key=os.environ["IP_API_KEY"],
       base_url="https://api.inferenceport.ai/v1",
   )

   response = client.chat.completions.create(
       model="lightning",
       messages=[{"role": "user", "content": "Hello!"}],
   )
   print(response.choices[0].message.content)

JavaScript:

.. code-block:: javascript

   import OpenAI from "openai";

   const client = new OpenAI({
     apiKey: process.env.IP_API_KEY,
     baseURL: "https://api.inferenceport.ai/v1",
   });

   const response = await client.chat.completions.create({
     model: "lightning",
     messages: [{ role: "user", content: "Hello!" }],
   });
   console.log(response.choices[0].message.content);

4. Stream the reply
-------------------

.. code-block:: python

   stream = client.chat.completions.create(
       model="lightning",
       messages=[{"role": "user", "content": "Write a haiku."}],
       stream=True,
   )
   for chunk in stream:
       if chunk.choices and chunk.choices[0].delta.content:
           print(chunk.choices[0].delta.content, end="")

Try other model types
---------------------

.. code-block:: bash

   # Image
   curl https://api.inferenceport.ai/v1/images/generations \
     -H "Authorization: Bearer $IP_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{"model": "lightning-image-turbo", "prompt": "A glass sculpture at sunrise"}'

   # Embeddings
   curl https://api.inferenceport.ai/v1/embeddings \
     -H "Authorization: Bearer $IP_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{"model": "text-embedding-3-small", "input": "Make this searchable."}'

Next
----

* :doc:`authentication` to restrict keys and use organizations.
* :doc:`../api/index` for every endpoint.
* :doc:`../cli/index` to do the same from a terminal.
