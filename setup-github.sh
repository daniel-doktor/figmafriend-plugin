#!/bin/bash

# FigmaFriend Plugin - GitHub Setup Script
# This script helps you set up and push the plugin to GitHub

set -e

echo "🚀 FigmaFriend Plugin - GitHub Setup"
echo "===================================="
echo ""

# Check if git is installed
if ! command -v git &> /dev/null; then
    echo "❌ Git is not installed. Please install Git first."
    exit 1
fi

cd "$(dirname "$0")"

# Check if git config is set
if [ -z "$(git config user.email)" ] && [ -z "$(git config --global user.email)" ]; then
    echo "📧 Git configuration needed"
    echo ""
    read -p "Enter your GitHub email: " GIT_EMAIL
    read -p "Enter your name: " GIT_NAME
    
    git config user.email "$GIT_EMAIL"
    git config user.name "$GIT_NAME"
    echo "✅ Git configured"
    echo ""
fi

# Check if commit exists
if ! git rev-parse HEAD &> /dev/null; then
    echo "📝 Creating initial commit..."
    git commit -m "Initial release: FigmaFriend plugin with MCP server integration

- AI-powered design assistant for Figma
- Auto-open on selection
- Relaunch buttons in Properties panel
- Customizable UI (Normal/Compact mode)
- MCP server integration for intelligent commands
- Error-only notifications for clean UX"
    echo "✅ Commit created"
    echo ""
else
    echo "ℹ️  Repository already has commits"
    echo ""
fi

# Check if remote exists
if ! git remote get-url origin &> /dev/null 2>&1; then
    echo "🔗 GitHub repository setup"
    echo ""
    echo "Please create a GitHub repository first:"
    echo "1. Go to https://github.com/new"
    echo "2. Create a new repository (don't initialize with README)"
    echo "3. Copy the repository URL"
    echo ""
    read -p "Enter your GitHub repository URL (e.g., https://github.com/username/repo.git): " REPO_URL
    
    if [ -n "$REPO_URL" ]; then
        git remote add origin "$REPO_URL"
        echo "✅ Remote added"
        echo ""
        
        echo "📤 Pushing to GitHub..."
        git branch -M main
        git push -u origin main
        echo ""
        echo "✅ Successfully pushed to GitHub!"
        echo ""
        echo "🎉 Your plugin is now on GitHub!"
        echo "Share this URL: $REPO_URL"
    else
        echo "⚠️  No URL provided. You can add it later with:"
        echo "   git remote add origin <your-repo-url>"
        echo "   git push -u origin main"
    fi
else
    echo "ℹ️  Remote already configured: $(git remote get-url origin)"
    echo ""
    read -p "Push to GitHub now? (y/n) " -n 1 -r
    echo ""
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        git branch -M main 2>/dev/null || true
        git push -u origin main
        echo "✅ Pushed to GitHub!"
    fi
fi

echo ""
echo "✨ Setup complete!"
echo ""
echo "For future updates:"
echo "  git add ."
echo "  git commit -m 'Your update message'"
echo "  git push"

