import os
import sys

sys.path.insert(0, os.path.abspath("_ext"))

project = "InferencePort AI Docs"
copyright = "2026, InferencePort LLC"
author = "InferencePort LLC"

extensions = [
    "sphinx.ext.autosectionlabel",
    "ipai_agent",
]

exclude_patterns = ["_build", "Thumbs.db", ".DS_Store"]

autosectionlabel_prefix_document = True

# Read the Docs sets the canonical URL of the version being built.
html_baseurl = os.environ.get(
    "READTHEDOCS_CANONICAL_URL", "https://docs.inferenceport.ai/en/latest/"
)

html_theme = "inferenceport"
html_theme_path = ["_theme"]
html_title = "InferencePort AI Docs"
html_short_title = "Docs"
html_static_path = ["_static"]
html_favicon = "_static/favicon.svg"
html_copy_source = True
html_show_sphinx = False
