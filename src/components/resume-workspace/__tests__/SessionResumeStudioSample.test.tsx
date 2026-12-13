import { fireEvent, render, screen } from '@testing-library/react';
import SessionResumeStudio from '../SessionResumeStudio';
import { SAMPLE_JOB_DESCRIPTION, SAMPLE_RESUME_FILENAME } from '@/lib/samples/sampleResume';

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

test('the sample button loads a resume and job posting so the fit check can start', async () => {
  render(<SessionResumeStudio mode="library" />);

  fireEvent.click(await screen.findByRole('button', { name: 'Try with a sample resume' }));

  expect(await screen.findByText(SAMPLE_RESUME_FILENAME)).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Target job description' })).toHaveValue(SAMPLE_JOB_DESCRIPTION);
  expect(screen.queryByRole('button', { name: 'Try with a sample resume' })).not.toBeInTheDocument();
});

test('the sample keeps a job description the visitor already typed', async () => {
  render(<SessionResumeStudio mode="library" defaultJobDescription="Barista at a busy cafe, early shifts." />);

  fireEvent.click(await screen.findByRole('button', { name: 'Try with a sample resume' }));

  expect(await screen.findByText(SAMPLE_RESUME_FILENAME)).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Target job description' })).toHaveValue('Barista at a busy cafe, early shifts.');
});
