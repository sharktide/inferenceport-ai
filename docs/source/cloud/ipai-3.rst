.. meta::
   :description: IPAI-3 is InferencePort's adaptive model family. Choose Flash, Pro, Max or Ultra and call it through the OpenAI-compatible API.

IPAI-3 models
=============

IPAI-3 is a family of compound AI systems built on Helix, InferencePort's
adaptive inference architecture. For each request, Helix decides whether to
answer directly, cross-check, split the work between specialists or test
candidate code. It is not a single newly trained foundation model.

The family
----------

.. list-table::
   :widths: 22 18 60
   :header-rows: 1

   * - Model ID
     - Max output
     - Use it for
   * - ``ipai-3-flash``
     - 8,192
     - Everyday coding, questions and structured tasks where speed matters
   * - ``ipai-3-pro``
     - 16,384
     - Reasoning, programming and research with a balance of quality and cost
   * - ``ipai-3-max``
     - 32,000
     - Demanding code, multi-step reasoning and technical analysis
   * - ``ipai-3-ultra``
     - 32,000
     - The hardest research and programming work

All four have a configured context window of 256,000 tokens. Rates differ by
model; see the `model marketplace <https://inferenceport.ai/marketplace.html>`__.

Call a model
------------

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/chat/completions \
     -H "Authorization: Bearer $IP_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "model": "ipai-3-pro",
       "messages": [{"role": "user", "content": "Design a reliable job queue."}]
     }'

Change the model ID to change profiles; nothing else in your code changes.
IPAI-3 also works with the :doc:`Responses and Messages protocols
<../api/text-protocols>`.

.. _ipai-3-billing:

Billing
-------

IPAI-3 is billed per token at each model's listed input and output rates. The
counts cover every successful model call made for your request, including
internal work and tool rounds, so you can be billed for more tokens than your
prompt and the reply contain.

There is no per-request cap. Credits are held while a request runs, and the final
charge can be higher than that hold. ``usage.payg_credits_charged`` in the
response is what the request cost.

What to expect
--------------

* Harder requests can take longer and use more tokens, because several stages
  may run. Set client timeouts to match.
* Which stages run varies by request, and verification can't guarantee a
  correct answer.
* Streaming, function calling and structured output are supported; support can
  depend on the request.

Evaluation results and their method are on the
`IPAI-3 page <https://inferenceport.ai/ipai-3.html>`__.
