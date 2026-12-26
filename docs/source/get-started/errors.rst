.. meta::
   :description: InferencePort API status codes, the error response format, and which requests are safe to retry.

Errors and retries
==================

Errors use HTTP status codes with a JSON body that explains the problem:

.. code-block:: json

   {"detail": "Invalid authorization token"}

The files and batches endpoints use the OpenAI error shape instead,
``{"error": {"message": "...", "type": "invalid_request_error"}}``.
The realtime WebSocket reports errors as an ``error`` event followed by a
close code; see :doc:`../api/realtime-api`.

Status codes
------------

.. list-table::
   :widths: 10 55 35
   :header-rows: 1

   * - Code
     - Meaning
     - What to do
   * - ``400``
     - Invalid payload, missing field or unsupported option
     - Fix the request
   * - ``401``
     - Missing, invalid, expired or revoked credential
     - Check the key
   * - ``402``
     - Not enough credits
     - Add credits
   * - ``403``
     - Not allowed by key restrictions, organization policy or role
     - Change the key or policy
   * - ``404``
     - Unknown model or resource
     - Check the ID
   * - ``409``
     - Conflicts with the current state, such as a duplicate
     - Read the resource first
   * - ``413``
     - Prompt or upload is too large
     - Send less
   * - ``422``
     - The body is valid JSON but the values are not accepted
     - Fix the values
   * - ``429``
     - Rate limit or plan quota reached
     - Wait for ``Retry-After``
   * - ``500``, ``502``, ``503``, ``504``
     - Server or upstream provider failure
     - Retry with backoff

Retrying safely
---------------

* Retry ``429`` and ``503`` after the ``Retry-After`` delay.
* Back off exponentially on other ``5xx`` responses and cap the attempts.
* A timed-out generation may still have run and been charged. Check
  ``GET /v1/credits/ledger`` before repeating an expensive request.
* For video, 3D and audio jobs, poll the job you already created instead of
  submitting again.
