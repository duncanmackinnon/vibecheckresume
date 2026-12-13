import type {
  Analysis,
  GeneratedResume,
  GeneratedResumePreview,
  GeneratedResumePreviewItem,
  GeneratedResumePreviewSection,
  GeneratedResumePreviewSkillGroup,
  ResumeGenerationAnswers,
} from '../types';
import { getResumeGenerationQuestions } from './resumeGeneratorQuestions';

type ChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export interface ResumeGenerationInput {
  sourceText?: string;
  analysis: Analysis;
  jobDescription?: string;
  answers: ResumeGenerationAnswers;
}

let openai: any = null;

async function initializeOpenAI() {
  if (!openai) {
    try {
      const { default: OpenAI } = await import('openai');

      if (!process.env.DEEPSEEK_API_KEY) {
        throw new Error('DEEPSEEK_API_KEY is not configured');
      }

      openai = new OpenAI({
        apiKey: process.env.DEEPSEEK_API_KEY,
        baseURL: 'https://api.deepseek.com/',
      });
    } catch (error) {
      console.error('Failed to initialize DeepSeek client for resume generation.');
      throw new Error('Failed to initialize AI client');
    }
  }

  return openai;
}

function ensureSerializable<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

function trimForPrompt(text: string, maxChars = 14000): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > maxChars
    ? `${normalized.slice(0, maxChars)}\n\n[Content truncated for model context]`
    : normalized;
}

function readProperty(source: unknown, key: string): unknown {
  return source && typeof source === 'object'
    ? (source as Record<string, unknown>)[key]
    : undefined;
}

function toStringList(value: unknown, maxItems = 8): string[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  return value
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item == null) return '';
      return String(item);
    })
    .map((item) => item.replace(/\0/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .filter((item) => {
      const key = item.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, maxItems);
}

function toPreviewText(value: unknown, maxLength = 260): string {
  if (typeof value !== 'string') return '';

  return value
    .replace(/\0/g, '')
    .replace(/\$\\mid\$/g, '|')
    .replace(/\\(?:textbf|textit|emph|small|scshape)\{([^{}]*)\}/g, '$1')
    .replace(/\\href\{[^{}]*\}\{([^{}]*)\}/g, '$1')
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\\\\/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function toPreviewList(value: unknown, maxItems = 8, maxLength = 260): string[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  return value
    .map((item) => toPreviewText(item, maxLength))
    .filter(Boolean)
    .filter((item) => {
      const key = item.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, maxItems);
}

function normalizePreviewItem(value: unknown): GeneratedResumePreviewItem | null {
  if (typeof value === 'string') {
    const heading = toPreviewText(value, 160);
    return heading ? { heading, details: [] } : null;
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const heading =
    toPreviewText(readProperty(value, 'heading'), 180) ||
    toPreviewText(readProperty(value, 'title'), 180) ||
    toPreviewText(readProperty(value, 'name'), 180);
  const details = toPreviewList(
    readProperty(value, 'details') ?? readProperty(value, 'bullets') ?? readProperty(value, 'highlights'),
    6,
    360
  );

  if (!heading && details.length === 0) return null;

  return {
    heading: heading || details[0],
    subheading: toPreviewText(readProperty(value, 'subheading') ?? readProperty(value, 'organization'), 180) || undefined,
    meta: toPreviewText(readProperty(value, 'meta') ?? readProperty(value, 'technologies') ?? readProperty(value, 'location'), 180) || undefined,
    date: toPreviewText(readProperty(value, 'date') ?? readProperty(value, 'dates'), 120) || undefined,
    details: heading ? details : details.slice(1),
  };
}

function normalizePreviewSection(value: unknown): GeneratedResumePreviewSection | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const title = toPreviewText(readProperty(value, 'title'), 80);
  const rawItems = readProperty(value, 'items');
  const items = Array.isArray(rawItems)
    ? rawItems.map(normalizePreviewItem).filter((item): item is GeneratedResumePreviewItem => Boolean(item)).slice(0, 8)
    : [];

  if (!title || items.length === 0) return null;

  return { title, items };
}

function normalizePreviewSkillGroup(value: unknown): GeneratedResumePreviewSkillGroup | null {
  if (typeof value === 'string') {
    const skills = toPreviewList([value], 1, 80);
    return skills.length ? { label: 'Skills', skills } : null;
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const label = toPreviewText(readProperty(value, 'label') ?? readProperty(value, 'title'), 80);
  const skills = toPreviewList(readProperty(value, 'skills') ?? readProperty(value, 'items'), 14, 80);

  if (!label || skills.length === 0) return null;

  return { label, skills };
}

function createFallbackPreview(latex: string): GeneratedResumePreview {
  const body = latex.match(/\\begin\{document\}([\s\S]*?)\\end\{document\}/)?.[1] ?? latex;
  const lines = body
    .replace(/\\section\{([^{}]+)\}/g, '\n$1\n')
    .replace(/\\resumeItem\{([^{}]+)\}/g, '\n$1\n')
    .split(/\r?\n/)
    .map((line) => toPreviewText(line, 260))
    .filter((line) => line && !/^(begin|end|resumeSubHeadingList|resumeItemList)/i.test(line));

  const fullName = lines.find((line) => !/^(Experience|Projects|Education|Technical Skills)$/i.test(line)) ?? 'Generated Resume';
  const detailLines = lines.filter((line) => line !== fullName).slice(0, 10);

  return {
    fullName,
    contact: [],
    sections: detailLines.length
      ? [
          {
            title: 'Resume Preview',
            items: [{ heading: 'Generated resume content', details: detailLines }],
          },
        ]
      : [],
    skillGroups: [],
  };
}

function normalizeGeneratedResumePreview(value: unknown, latex: string): GeneratedResumePreview {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return createFallbackPreview(latex);
  }

  const sectionsValue = readProperty(value, 'sections');
  const skillGroupsValue = readProperty(value, 'skillGroups') ?? readProperty(value, 'skills');
  const fullName = toPreviewText(readProperty(value, 'fullName') ?? readProperty(value, 'name'), 120);
  const preview: GeneratedResumePreview = {
    fullName: fullName || createFallbackPreview(latex).fullName,
    contact: toPreviewList(readProperty(value, 'contact') ?? readProperty(value, 'contactDetails'), 8, 120),
    headline: toPreviewText(readProperty(value, 'headline') ?? readProperty(value, 'targetTitle'), 160) || undefined,
    summary: toPreviewText(readProperty(value, 'summary'), 500) || undefined,
    sections: Array.isArray(sectionsValue)
      ? sectionsValue
          .map(normalizePreviewSection)
          .filter((section): section is GeneratedResumePreviewSection => Boolean(section))
          .slice(0, 6)
      : [],
    skillGroups: Array.isArray(skillGroupsValue)
      ? skillGroupsValue
          .map(normalizePreviewSkillGroup)
          .filter((group): group is GeneratedResumePreviewSkillGroup => Boolean(group))
          .slice(0, 6)
      : [],
  };

  if (preview.sections.length === 0 && preview.skillGroups.length === 0) {
    const fallback = createFallbackPreview(latex);
    return {
      ...preview,
      sections: fallback.sections,
      skillGroups: fallback.skillGroups,
    };
  }

  return preview;
}

function parseJsonContent(content: string): unknown {
  const trimmed = content.trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(withoutFence);
  } catch {
    const firstBrace = withoutFence.indexOf('{');
    const lastBrace = withoutFence.lastIndexOf('}');

    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
      throw new Error('AI response did not contain a JSON object');
    }

    return JSON.parse(withoutFence.slice(firstBrace, lastBrace + 1));
  }
}

function stripMarkdownFence(value: string): string {
  return value
    .trim()
    .replace(/^```(?:latex|tex)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

// LaTeX structure is based on the user-provided ATS-friendly resume template.
export const LATEX_RESUME_PREAMBLE = String.raw`\documentclass[letterpaper,11pt]{article}

\usepackage{latexsym}
\usepackage[empty]{fullpage}
\usepackage{titlesec}
\usepackage{marvosym}
\usepackage[usenames,dvipsnames]{color}
\usepackage{verbatim}
\usepackage{enumitem}
\usepackage[hidelinks]{hyperref}
\usepackage{fancyhdr}
\usepackage[english]{babel}
\usepackage{tabularx}
\input{glyphtounicode}

\pagestyle{fancy}
\fancyhf{}
\fancyfoot{}
\renewcommand{\headrulewidth}{0pt}
\renewcommand{\footrulewidth}{0pt}

\addtolength{\oddsidemargin}{-0.5in}
\addtolength{\evensidemargin}{-0.5in}
\addtolength{\textwidth}{1in}
\addtolength{\topmargin}{-.5in}
\addtolength{\textheight}{1.0in}

\urlstyle{same}

\raggedbottom
\raggedright
\setlength{\tabcolsep}{0in}

\titleformat{\section}{
  \vspace{-4pt}\scshape\raggedright\large
}{}{0em}{}[\color{black}\titlerule \vspace{-5pt}]

\pdfgentounicode=1

\newcommand{\resumeItem}[1]{
  \item\small{
    {#1 \vspace{-2pt}}
  }
}

\newcommand{\resumeSubheading}[4]{
  \vspace{-2pt}\item
    \begin{tabular*}{0.97\textwidth}[t]{l@{\extracolsep{\fill}}r}
      \textbf{#1} & #2 \\
      \textit{\small#3} & \textit{\small #4} \\
    \end{tabular*}\vspace{-7pt}
}

\newcommand{\resumeSubSubheading}[2]{
    \item
    \begin{tabular*}{0.97\textwidth}{l@{\extracolsep{\fill}}r}
      \textit{\small#1} & \textit{\small #2} \\
    \end{tabular*}\vspace{-7pt}
}

\newcommand{\resumeProjectHeading}[2]{
    \item
    \begin{tabular*}{0.97\textwidth}{l@{\extracolsep{\fill}}r}
      \small#1 & #2 \\
    \end{tabular*}\vspace{-7pt}
}

\newcommand{\resumeSubItem}[1]{\resumeItem{#1}\vspace{-4pt}}

\renewcommand\labelitemii{$\vcenter{\hbox{\tiny$\bullet$}}$}

\newcommand{\resumeSubHeadingListStart}{\begin{itemize}[leftmargin=0.15in, label={}]}
\newcommand{\resumeSubHeadingListEnd}{\end{itemize}}
\newcommand{\resumeItemListStart}{\begin{itemize}}
\newcommand{\resumeItemListEnd}{\end{itemize}\vspace{-5pt}}`;

export const LATEX_RESUME_TEMPLATE = String.raw`${LATEX_RESUME_PREAMBLE}

\begin{document}

\begin{center}
    \textbf{\Huge \scshape FULL NAME} \\ \vspace{1pt}
    \small CONTACT DETAILS
\end{center}

\section{Experience}
  \resumeSubHeadingListStart
    \resumeSubheading
      {TITLE}{DATES}
      {ORGANIZATION}{}
      \resumeItemListStart
        \resumeItem{Impact-focused bullet with action, scope, and result}
      \resumeItemListEnd
  \resumeSubHeadingListEnd

\section{Projects}
  \resumeSubHeadingListStart
    \resumeProjectHeading
      {\textbf{PROJECT NAME} $|$ \emph{Technologies}}{DATES}
      \resumeItemListStart
        \resumeItem{Project bullet with technical evidence and outcome}
      \resumeItemListEnd
  \resumeSubHeadingListEnd

\section{Education}
  \resumeSubHeadingListStart
    \resumeSubheading
      {Credential or Degree}{Dates}
      {Field or issuer}{}
  \resumeSubHeadingListEnd

\section{Technical Skills}
 \begin{itemize}[leftmargin=0.15in, label={}]
    \small{\item{
     \textbf{Languages}{: } \\
     \textbf{Frameworks}{: } \\
     \textbf{Developer Tools}{: } \\
     \textbf{Libraries}{: }
    }}
 \end{itemize}

\end{document}`;

function wrapLatexBody(body: string): string {
  return `${LATEX_RESUME_PREAMBLE}\n\n\\begin{document}\n\n${body.trim()}\n\n\\end{document}`;
}

function ensureTemplateDocument(latex: string): string {
  const trimmed = stripMarkdownFence(latex).replace(/\r\n/g, '\n').replace(/\0/g, '').trim();

  if (!trimmed) {
    throw new Error('Generated resume is empty');
  }

  if (/\\documentclass\b/.test(trimmed)) {
    return trimmed;
  }

  if (/\\begin\{document\}/.test(trimmed)) {
    return `${LATEX_RESUME_PREAMBLE}\n\n${trimmed}`;
  }

  return wrapLatexBody(trimmed);
}

function assertSafeLatex(latex: string): void {
  const latexWithoutAllowedInput = latex.replace(/\\input\{glyphtounicode\}/g, '');
  const unsafePattern = /\\(?:write18|openout|read|include|includeonly|newread|newwrite|catcode)\b|\\usepackage\s*(?:\[[^\]]*\])?\s*\{shellesc\}|\\input\s*\{/i;

  if (unsafePattern.test(latexWithoutAllowedInput)) {
    throw new Error('Generated resume contains unsafe LaTeX commands');
  }
}

export function normalizeGeneratedResume(payload: unknown): GeneratedResume {
  if (!payload || typeof payload !== 'object') {
    throw new Error('AI response was not a JSON object');
  }

  const rawLatex = readProperty(payload, 'latex') ?? readProperty(payload, 'latexDocument');
  const latexText = typeof rawLatex === 'string' ? rawLatex : '';
  const latex = ensureTemplateDocument(latexText);

  if (!/\\begin\{document\}/.test(latex) || !/\\end\{document\}/.test(latex)) {
    throw new Error('Generated resume must include a LaTeX document body');
  }

  if (latex.length > 70000) {
    throw new Error('Generated resume is too large');
  }

  if (/Jake Ryan|jake@su\.edu/i.test(latex)) {
    throw new Error('Generated resume contains sample template content');
  }

  if (/FULL NAME|CONTACT DETAILS|PROJECT NAME|Impact-focused bullet|ORGANIZATION/i.test(latex)) {
    throw new Error('Generated resume contains unresolved template placeholders');
  }

  assertSafeLatex(latex);

  return {
    latex,
    preview: normalizeGeneratedResumePreview(readProperty(payload, 'preview'), latex),
    tailoringNotes: toStringList(readProperty(payload, 'tailoringNotes'), 10),
    assumptions: toStringList(readProperty(payload, 'assumptions'), 8),
    followUpQuestions: toStringList(readProperty(payload, 'followUpQuestions'), 6),
  };
}

function buildEvidenceSnapshot(analysis: Analysis) {
  return {
    score: analysis.score,
    matchedSkills: analysis.matchedSkills,
    missingSkills: analysis.missingSkills,
    recommendations: analysis.recommendations,
    resumeBuilderProfile: analysis.resumeBuilderProfile,
    resumeSections: analysis.resumeSections,
    roleRequirements: analysis.roleRequirements,
    priorityActions: analysis.priorityActions,
    evaluation: analysis.evaluation,
  };
}

function buildResumeGenerationPrompt(input: ResumeGenerationInput): string {
  return `
Generate a tailored ATS-friendly LaTeX resume for the target role.

Use the supplied resume evidence from the previous analysis, extracted resume-builder profile, job description, and user answers. The previous analysis and resumeBuilderProfile are the source of resume facts; the user answers override extracted profile values and fill missing role-relevant details.

Rules:
- Return valid JSON only. Do not include markdown fences or text outside JSON.
- The "latex" value must be a complete LaTeX document using the provided template commands and structure.
- Use ASCII punctuation and escape LaTeX special characters in content: &, %, $, #, _, {, }, ~, ^, and backslash.
- Do not invent employers, job titles, dates, degrees, links, metrics, credentials, projects, skills, tools, or technologies.
- A skill, tool, or technology may appear only if the original resume, the resume-builder profile, or the user answers mention it. Missing skills from the job description are gaps to ask about, not facts to add.
- If a fact is missing, omit it or list a concise question in followUpQuestions.
- Optimize for concise ATS-friendly resume density (targeting one page when reasonable): crisp heading, 2-4 high-impact bullets per role or project, and role-relevant grouped technical skills. Preserve real employers, job titles, dates, education, and credentials without inventing or merging distinct roles.
- Rewrite bullets to emphasize action, technical scope, and measurable outcome when evidence supports it.
- Prioritize roleRequirements, priorityActions, and matched skills from the prior analysis. Include a missing skill only when the user answers confirm real experience with it; otherwise leave it out and, if useful, ask about it in followUpQuestions.
- Use resumeBuilderProfile for heading/contact/profile details when present, unless the user answers override them.
- Do not include demographic, age, gender, nationality, citizenship, marital, disability, race, religion, exact address, salary, photo, or grade/GPA signals unless the user explicitly asks for a job-relevant credential.
- Education can include credential, degree, field, certification, coursework, or issuer when supported by evidence or user answers.
- GitHub, portfolio, and open-source evidence must come only from the provided analysis or user answers. Do not fetch external data.
- Do not include unsafe LaTeX commands such as write18, shellesc, arbitrary input/include, read, openout, or file operations.
- Also return a "preview" object that mirrors the LaTeX resume in clean plain text for the app preview page.
- The preview must not contain LaTeX commands, markdown, placeholders, or unsupported facts.

JSON schema:
{
  "latex": string,
  "preview": {
    "fullName": string,
    "contact": string[],
    "headline": string,
    "summary": string,
    "sections": [
      {
        "title": string,
        "items": [
          {
            "heading": string,
            "subheading": string,
            "meta": string,
            "date": string,
            "details": string[]
          }
        ]
      }
    ],
    "skillGroups": [
      {
        "label": string,
        "skills": string[]
      }
    ]
  },
  "tailoringNotes": string[],
  "assumptions": string[],
  "followUpQuestions": string[]
}

LaTeX template to use:
${LATEX_RESUME_TEMPLATE}

Targeted questions shown to the user:
${JSON.stringify(getResumeGenerationQuestions(input.analysis, input.jobDescription ?? ''), null, 2)}

User answers:
${JSON.stringify(input.answers, null, 2)}

Resume evidence from previous analysis:
${trimForPrompt(JSON.stringify(buildEvidenceSnapshot(input.analysis), null, 2), 22000)}

Original resume (authoritative source; preserve facts and chronology):
${input.sourceText ? trimForPrompt(input.sourceText, 10000) : 'Use the supplied evidence and answers.'}

Job description:
${trimForPrompt(input.jobDescription ?? '', 14000)}
`.trim();
}

function buildRepairPrompt(rawContent: string, parseError: unknown): string {
  return `
The previous response should have been JSON but JSON.parse failed.

Parse error:
${parseError instanceof Error ? parseError.message : String(parseError)}

Return valid JSON only using this schema:
{
  "latex": string,
  "preview": {
    "fullName": string,
    "contact": string[],
    "headline": string,
    "summary": string,
    "sections": [
      {
        "title": string,
        "items": [
          {
            "heading": string,
            "subheading": string,
            "meta": string,
            "date": string,
            "details": string[]
          }
        ]
      }
    ],
    "skillGroups": [
      {
        "label": string,
        "skills": string[]
      }
    ]
  },
  "tailoringNotes": string[],
  "assumptions": string[],
  "followUpQuestions": string[]
}

Rules:
- Preserve the generated LaTeX resume content.
- Preserve or reconstruct the preview fields from the same resume content.
- Escape all JSON string backslashes and newlines correctly.
- Do not include markdown fences.
- Do not add text outside the JSON object.

Invalid response to repair:
${rawContent}
`.trim();
}

async function requestDeepSeekContent(client: any, messages: ChatMessage[]): Promise<string> {
  const completion = await createDeepSeekCompletion(client, messages);
  const content = completion?.choices?.[0]?.message?.content;

  if (!content) {
    throw new Error('DeepSeek returned an empty response');
  }

  return content;
}

async function createDeepSeekCompletion(client: any, messages: ChatMessage[]) {
  const params = {
    messages,
    model: 'deepseek-chat',
    temperature: 0.1,
    max_tokens: 8000,
    response_format: { type: 'json_object' },
  };

  try {
    return await client.chat.completions.create(params);
  } catch (error: any) {
    const message = typeof error?.message === 'string' ? error.message : '';
    const responseBody = JSON.stringify(error?.response ?? {});
    const appearsResponseFormatRelated =
      error?.status === 400 &&
      /response[_ ]?format|json_object/i.test(`${message} ${responseBody}`);

    if (!appearsResponseFormatRelated) {
      throw error;
    }

    console.warn('DeepSeek JSON mode was rejected for resume generation; retrying without response_format.', {
      status: error?.status,
    });

    const { response_format: _responseFormat, ...fallbackParams } = params;
    return client.chat.completions.create(fallbackParams);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionsTerm(text: string, term: string): boolean {
  const needle = term.trim().toLowerCase();
  if (!needle) return false;
  const pattern = new RegExp(`(^|[^a-z0-9+#.])${escapeRegExp(needle)}(?=$|[^a-z0-9+#])`);
  return pattern.test(text.toLowerCase());
}

/**
 * Returns the job-description skills that the generated resume mentions even though nothing
 * the candidate supplied (original resume, extracted profile, or answers) mentions them.
 */
export function findUnsupportedSkills(resume: GeneratedResume, input: ResumeGenerationInput): string[] {
  const evidence = [
    input.sourceText ?? '',
    JSON.stringify(input.analysis.resumeBuilderProfile ?? {}),
    JSON.stringify(input.analysis.resumeSections ?? {}),
    ...Object.values(input.answers ?? {}),
  ].join('\n');
  const output = `${resume.latex}\n${JSON.stringify(resume.preview)}`;
  const seen = new Set<string>();

  return (input.analysis.missingSkills ?? []).filter((skill) => {
    const key = skill.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return mentionsTerm(output, skill) && !mentionsTerm(evidence, skill);
  });
}

function buildUnsupportedSkillsPrompt(skills: string[]): string {
  return `
The resume you returned mentions ${skills.join(', ')}, but nothing in the original resume, the resume-builder profile, or the user answers supports ${skills.length === 1 ? 'it' : 'them'}.
Return the same JSON object with every mention of ${skills.length === 1 ? 'that skill' : 'those skills'} removed from "latex" and "preview". Keep everything else unchanged.
You may add one question about ${skills.length === 1 ? 'it' : 'them'} to "followUpQuestions". Return valid JSON only.
`.trim();
}

async function parseOrRepair(client: any, content: string): Promise<GeneratedResume> {
  try {
    return ensureSerializable(normalizeGeneratedResume(parseJsonContent(content)));
  } catch (parseError) {
    console.warn('Resume generation response was not valid JSON. Requesting repair.');

    const repairedContent = await requestDeepSeekContent(client, [
      {
        role: 'system',
        content: 'You repair malformed JSON. Return only valid JSON and preserve the original content.',
      },
      { role: 'user', content: buildRepairPrompt(content, parseError) },
    ]);

    return ensureSerializable(normalizeGeneratedResume(parseJsonContent(repairedContent)));
  }
}

export async function generateTailoredResume(input: ResumeGenerationInput): Promise<GeneratedResume> {
  const client = await initializeOpenAI();
  const prompt = buildResumeGenerationPrompt(input);
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: 'You are an expert resume writer and LaTeX formatter. Return only valid JSON.',
    },
    { role: 'user', content: prompt },
  ];

  try {
    const content = await requestDeepSeekContent(client, messages);
    let resume = await parseOrRepair(client, content);

    const unsupported = findUnsupportedSkills(resume, input);
    if (unsupported.length === 0) return resume;

    console.warn('Resume generation added skills without evidence. Requesting a corrected version.', {
      count: unsupported.length,
    });
    try {
      const correctedContent = await requestDeepSeekContent(client, [
        ...messages,
        { role: 'assistant', content },
        { role: 'user', content: buildUnsupportedSkillsPrompt(unsupported) },
      ]);
      resume = await parseOrRepair(client, correctedContent);
    } catch {
      // Keep the first draft and flag the unsupported skills below.
    }

    const stillUnsupported = findUnsupportedSkills(resume, input);
    if (stillUnsupported.length > 0) {
      resume.tailoringNotes = [
        `Check before sending: this draft mentions ${stillUnsupported.join(', ')}, which your resume and answers don't show. Remove ${stillUnsupported.length === 1 ? 'it' : 'them'} unless you have that experience.`,
        ...resume.tailoringNotes,
      ];
    }
    return resume;
  } catch (error: any) {
    console.error('DeepSeek resume generation error:', {
      status: error?.status,
    });
    throw new Error('Resume generation failed. Please try again.');
  }
}
