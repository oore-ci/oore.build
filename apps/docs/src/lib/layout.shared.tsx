import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared'

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <svg
          viewBox="-2 -2 396 104"
          role="img"
          aria-label="Oore"
          fill="none"
          stroke="currentColor"
          strokeWidth="20"
          className="h-4.5 w-auto"
        >
          <circle cx="50" cy="50" r="40" />
          <circle cx="164" cy="50" r="50" fill="currentColor" stroke="none" />
          <path d="M238 0V100M238 52A40 40 0 0 1 278 10" />
          <path d="M302 50H382A40 40 0 1 0 372.6 75.7" strokeLinejoin="round" />
        </svg>
      ),
      url: '/',
    },
    githubUrl: 'https://github.com/oore-ci/oore.build',
    themeSwitch: {
      mode: 'light-dark-system',
    },
  }
}
