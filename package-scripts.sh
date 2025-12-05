#!/bin/bash
# Helper scripts for plugin maintenance

case "$1" in
  "commit")
    git add .
    read -p "Commit message: " MSG
    git commit -m "$MSG"
    echo "✅ Committed. Run 'git push' to upload."
    ;;
  "update")
    git add .
    git commit -m "Update plugin"
    git push
    echo "✅ Updated on GitHub"
    ;;
  "release")
    read -p "Version (e.g., v1.0.0): " VERSION
    git tag "$VERSION"
    git push origin "$VERSION"
    echo "✅ Release $VERSION created"
    ;;
  *)
    echo "Usage: ./package-scripts.sh [commit|update|release]"
    ;;
esac
