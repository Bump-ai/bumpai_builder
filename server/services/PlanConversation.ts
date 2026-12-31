import type { IPlanningQuestion } from '../models/ProjectMetadata.mongoose.js';
import { PLAN_INTRO_QUESTION_ID } from '../../src/lib/builder/planning-copy.js';

export function introPlanningQuestion(): IPlanningQuestion {
  return {
    id: PLAN_INTRO_QUESTION_ID,
    question: 'What would you like to build?',
    options: [
      { id: 'landing-site', label: 'Landing or marketing site', description: 'Present a brand, service, or idea.' },
      { id: 'web-app', label: 'Web app with features', description: 'Create a useful tool or interactive product.' },
      { id: 'commerce-booking', label: 'E-commerce or booking', description: 'Let people shop, reserve, or schedule.' },
      { id: 'something-else', label: 'Something else', description: 'Tell me more in the next step.' },
    ],
    allowCustom: true,
  };
}

export function isIntroPlanningQuestion(questions: IPlanningQuestion[]): boolean {
  return questions.length === 1 && questions[0]?.id === PLAN_INTRO_QUESTION_ID;
}

export function briefFromIntroAnswer(answer: string): string {
  const labels: Record<string, string> = {
    'landing-site': 'Build a landing or marketing site',
    'web-app': 'Build a web app with features',
    'commerce-booking': 'Build an e-commerce or booking experience',
    'something-else': 'Plan something else for the web; clarify the idea before implementation',
  };
  return labels[answer] || answer.trim().slice(0, 2000);
}
