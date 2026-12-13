import type { Analysis, GeneratedResume } from '../../types';

const mockCreate = jest.fn();

jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    chat: { completions: { create: mockCreate } },
  })),
}));

import { findUnsupportedSkills, generateTailoredResume } from '../resumeGenerator';

const sourceText = `Jane Doe
Frontend Engineer at Acme, 2021 - Present
- Built React and TypeScript dashboards
- Deployed services with Docker`;

const analysis = {
  score: 72,
  matchedSkills: [{ name: 'React', match: true }],
  missingSkills: ['Kubernetes', 'Helm', 'Docker'],
  recommendations: {},
  detailedAnalysis: '',
} as unknown as Analysis;

function draft(skills: string[]): string {
  return JSON.stringify({
    latex: String.raw`\documentclass{article}
\begin{document}
Jane Doe. Skills: ${skills.join(', ')}
\end{document}`,
    preview: {
      fullName: 'Jane Doe',
      contact: [],
      headline: 'Frontend Engineer',
      summary: 'Frontend engineer.',
      sections: [],
      skillGroups: [{ label: 'Tools', skills }],
    },
    tailoringNotes: [],
    assumptions: [],
    followUpQuestions: [],
  });
}

function reply(content: string) {
  return { choices: [{ message: { content } }] };
}

const input = { sourceText, analysis, jobDescription: 'Kubernetes, Helm, Docker, React', answers: {} };

beforeAll(() => {
  process.env.DEEPSEEK_API_KEY = 'test-key';
});

beforeEach(() => {
  mockCreate.mockReset();
});

describe('findUnsupportedSkills', () => {
  it('flags job-description skills that only the generated resume mentions', () => {
    const resume = JSON.parse(draft(['React', 'Docker', 'Kubernetes', 'Helm'])) as GeneratedResume;
    expect(findUnsupportedSkills(resume, input)).toEqual(['Kubernetes', 'Helm']);
  });

  it('accepts a missing skill once the user confirms it in an answer', () => {
    const resume = JSON.parse(draft(['Kubernetes'])) as GeneratedResume;
    expect(
      findUnsupportedSkills(resume, { ...input, answers: { gaps: 'I ran Kubernetes clusters for two years.' } }),
    ).toEqual([]);
  });
});

describe('generateTailoredResume skill guard', () => {
  it('asks for a corrected draft when the first one adds unsupported skills', async () => {
    mockCreate
      .mockResolvedValueOnce(reply(draft(['React', 'Kubernetes', 'Helm'])))
      .mockResolvedValueOnce(reply(draft(['React', 'Docker'])));

    const result = await generateTailoredResume(input);

    expect(mockCreate).toHaveBeenCalledTimes(2);
    const correction = mockCreate.mock.calls[1][0].messages.at(-1).content;
    expect(correction).toContain('Kubernetes, Helm');
    expect(result.preview.skillGroups[0].skills).toEqual(['React', 'Docker']);
    expect(result.tailoringNotes).toEqual([]);
  });

  it('flags skills that survive the correction', async () => {
    mockCreate
      .mockResolvedValueOnce(reply(draft(['React', 'Kubernetes'])))
      .mockResolvedValueOnce(reply(draft(['React', 'Kubernetes'])));

    const result = await generateTailoredResume(input);

    expect(result.tailoringNotes[0]).toMatch(/^Check before sending: this draft mentions Kubernetes/);
  });

  it('makes one request when every skill is supported', async () => {
    mockCreate.mockResolvedValueOnce(reply(draft(['React', 'Docker'])));

    await generateTailoredResume(input);

    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});
