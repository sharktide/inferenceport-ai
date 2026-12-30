.. meta::
   :description: Council MCP gives Claude Code, Cursor, VS Code and Claude Desktop a tool that asks several models, has them review each other and synthesizes one answer.

Council MCP
===========

Council is a hosted MCP server. Its ``council_reason`` tool sends a problem to
several models, has them review each other's answers, and has judge models
write one final result. Use it for questions where a second opinion is worth
the extra cost, such as a risky migration or a design review.

Connect
-------

The server speaks Streamable HTTP at:

.. code-block:: text

   https://api.inferenceport.ai/mcp/council/

Sign in with OAuth when your client offers it, or send an API key as a bearer
token. For Claude Code:

.. code-block:: bash

   claude mcp add --transport http council https://api.inferenceport.ai/mcp/council/

``ipx mcp council connect`` prints ready-made settings for other clients; see
:doc:`../cli/mcp-council`.

Tools
-----

.. list-table::
   :widths: 30 70
   :header-rows: 1

   * - Tool
     - Does
   * - ``council_reason``
     - Runs a council on ``problem``. Optional: ``tier``,
       ``iteration_rounds`` (1 to 3), ``custom_models``, ``custom_judges``.
   * - ``council_list_tiers``
     - Lists tiers, their models and current surcharges
   * - ``council_list_models``
     - Lists the models you can put on a custom council

Tiers and cost
--------------

Every model call is billed to your key at the model's rate, plus a flat
surcharge per run.

.. list-table::
   :widths: 24 46 30
   :header-rows: 1

   * - Tier
     - Make-up
     - Surcharge (credits)
   * - ``basic`` (default)
     - 5 low-cost models, 1 judge
     - 0.10
   * - ``standard``
     - 12 mid-range models, 2 judges
     - 0.15
   * - ``advanced``
     - 10 advanced models, 2 judges
     - 0.50
   * - ``ultra``
     - 10 high-end models, 3 judges
     - 2
   * - ``elite``
     - 10 flagship models, 5 judges
     - 5

Model line-ups change; ``council_list_tiers`` is the live list. A problem can
be up to 20,000 characters, and each user can run two councils at once.

Bill an organization
--------------------

An organization API key bills that organization. With OAuth, add the
``X-InferencePort-Org: <slug>`` header.
