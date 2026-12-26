import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { App } from './App';

it('shows the Spawnr name', () => {
  render(<App />);

  // getByRole throws when the heading is missing.
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Spawnr');
});
