import React from 'react';
import { FileText, Puzzle, Info, BookOpen, Github } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation';
import './BottomNav.css';

function BottomNav({ puzzleMode, onSwitchToPages, onSwitchToPuzzle, onOpenInfo, onOpenHistory }) {
    const { t } = useTranslation();

    return (
        <nav className="bottom-nav">
            <button
                className={`bottom-nav-item ${!puzzleMode ? 'active' : ''}`}
                onClick={onSwitchToPages}
            >
                <FileText size={20} />
                <span>{t('pagesMode')}</span>
            </button>
            <button
                className={`bottom-nav-item ${puzzleMode ? 'active' : ''}`}
                onClick={onSwitchToPuzzle}
            >
                <Puzzle size={20} />
                <span>{t('puzzleMode')}</span>
            </button>
            <button className="bottom-nav-item" onClick={onOpenInfo}>
                <Info size={20} />
                <span>{t('about')}</span>
            </button>
            <button className="bottom-nav-item" onClick={onOpenHistory}>
                <BookOpen size={20} />
                <span>{t('history')}</span>
            </button>
            <a
                className="bottom-nav-item"
                href="https://github.com/mycopok/bitkee"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="GitHub"
                title="GitHub"
            >
                <Github size={20} />
                <span>{t('github')}</span>
            </a>
        </nav>
    );
}

export default BottomNav;
