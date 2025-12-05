#!/bin/bash

# Quick script to push to GitHub after repository is created

set -e

cd "$(dirname "$0")"

echo "🚀 FigmaFriend Plugin - Push to GitHub"
echo "======================================"
echo ""

# Check if remote exists
if git remote get-url origin &> /dev/null 2>&1; then
    echo "✅ Remote already configured: $(git remote get-url origin)"
    echo ""
    read -p "Push to GitHub now? (y/n) " -n 1 -r
    echo ""
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        git branch -M main 2>/dev/null || true
        git push -u origin main
        echo ""
        echo "✅ Successfully pushed to GitHub!"
        echo ""
        echo "🎉 Your plugin is now available!"
        echo "Share this URL: $(git remote get-url origin | sed 's/\.git$//')"
    fi
else
    echo "📋 To push to GitHub:"
    echo ""
    echo "1. Create a repository at: https://github.com/new"
    echo "   (Don't initialize with README)"
    echo ""
    echo "2. Then run:"
    echo "   git remote add origin https://github.com/YOUR_USERNAME/REPO_NAME.git"
    echo "   git branch -M main"
    echo "   git push -u origin main"
    echo ""
    echo "Or run this script again after adding the remote."
    echo ""
    read -p "Enter your GitHub repository URL (or press Enter to skip): " REPO_URL
    
    if [ -n "$REPO_URL" ]; then
        git remote add origin "$REPO_URL"
        git branch -M main
        git push -u origin main
        echo ""
        echo "✅ Successfully pushed to GitHub!"
        echo "🎉 Your plugin is now available at: $REPO_URL"
    fi
fi

