#!/usr/bin/env bash
# Runs the check for action.yml: writes the job summary, updates the pull request comment and sets the exit code.
set -euo pipefail

report="$(mktemp)"
args=(check --since "$SINCE" --format md --output "$report")
if [ -n "$FAIL_ON" ]; then args+=(--fail-on "$FAIL_ON"); fi
if [ -n "$BASE" ]; then args+=(-- "$BASE"); fi

# Exit code 1 means the risk level was reached, which should still be reported. Anything higher is an error.
status=0
node "$ACTION_PATH/dist/cli.js" "${args[@]}" || status=$?
if [ "$status" -gt 1 ]; then exit "$status"; fi

cat "$report" >> "$GITHUB_STEP_SUMMARY"
echo "level=$(sed -nE 's/^### .*Change risk: (low|medium|high)$/\1/p' "$report" | head -n 1)" >> "$GITHUB_OUTPUT"

if [ "$COMMENT" = "true" ] && [ -n "$PULL_REQUEST" ]; then
    comments="repos/$GITHUB_REPOSITORY/issues/$PULL_REQUEST/comments"
    mine='.[] | select(.user.type == "Bot" and (.body | startswith("<!-- repochurn-check -->"))) | .id'
    if ids="$(gh api --paginate "$comments" --jq "$mine")" &&
        if [ -n "$ids" ]; then
            gh api --method PATCH "repos/$GITHUB_REPOSITORY/issues/comments/${ids%%$'\n'*}" -F "body=@$report" > /dev/null
        else
            gh api --method POST "$comments" -F "body=@$report" > /dev/null
        fi
    then
        echo "Updated the pull request comment."
    else
        # Pull requests from forks get a read-only token. The result is still in the job summary.
        echo "::warning::Could not comment on the pull request. Give the job the permission \"pull-requests: write\"."
    fi
fi
exit "$status"
