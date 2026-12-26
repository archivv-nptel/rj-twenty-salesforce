import { REACT_APP_SERVER_BASE_URL } from '~/config';
import { lazy, useMemo } from 'react';

import { createBrowserRouter } from 'react-router-dom';
import { AppPath } from 'twenty-shared/types';

import { LazyRoute } from '@/app/components/LazyRoute';
import { WorkspaceAppProviders } from '@/app/components/WorkspaceAppProviders';
import { WorkspaceRouteObjectsProvider } from '@/app/routing/components/WorkspaceRouteObjectsProvider';
import { createWorkspaceRouteObjects } from '@/app/routing/utils/createWorkspaceRouteObjects';
import { getWorkspaceRouteObjectsForSurface } from '@/app/routing/utils/getWorkspaceRouteObjectsForSurface';
import { VerifyEmail } from '@/auth/components/VerifyEmail';
import { AppRouteErrorFallback } from '@/error-handler/components/AppRouteErrorFallback';
import { MinimalMetadataGate } from '@/metadata-store/components/MinimalMetadataGate';
import { OnboardingActivationOutlet } from '@/onboarding/components/OnboardingActivationOutlet';
import { OnboardingPageLoader } from '@/onboarding/components/OnboardingPageLoader';
import { OnboardingStepLayout } from '@/onboarding/components/OnboardingStepLayout';
import { OnboardingStepPageLoader } from '@/onboarding/components/OnboardingStepPageLoader';
import { OnboardingTransitionOutlet } from '@/onboarding/components/OnboardingTransitionOutlet';
import { AuthFlowLayout } from '@/ui/layout/page/components/AuthFlowLayout';
import { BlankLayout } from '@/ui/layout/page/components/BlankLayout';
import { DefaultLayout } from '@/app/components/DefaultLayout';
import { MainAppLayoutWithSidePanel } from '@/app/components/MainAppLayoutWithSidePanel';
import { Verify } from '~/pages/onboarding/Verify';
import { lazyWithPreload } from '~/utils/lazyWithPreload';

const R26ProdHubPage = lazy(() =>
  import('@/r26-prod/components/R26ProdHubPage').then((module) => ({
    default: module.R26ProdHubPage,
  })),
);

const R26Batch1ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch1ConsolePage').then((module) => ({
    default: module.R26Batch1ConsolePage,
  })),
);

const R26Batch2ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch2ConsolePage').then((module) => ({
    default: module.R26Batch2ConsolePage,
  })),
);

const R26Batch3ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch3ConsolePage').then((module) => ({
    default: module.R26Batch3ConsolePage,
  })),
);

const R26Batch4ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch4ConsolePage').then((module) => ({
    default: module.R26Batch4ConsolePage,
  })),
);

const R26Batch5ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch5ConsolePage').then((module) => ({
    default: module.R26Batch5ConsolePage,
  })),
);

const R26Batch6ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch6ConsolePage').then((module) => ({
    default: module.R26Batch6ConsolePage,
  })),
);

const R26Batch7ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch7ConsolePage').then((module) => ({
    default: module.R26Batch7ConsolePage,
  })),
);

const R26Batch8ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch8ConsolePage').then((module) => ({
    default: module.R26Batch8ConsolePage,
  })),
);

const R26Batch9ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch9ConsolePage').then((module) => ({
    default: module.R26Batch9ConsolePage,
  })),
);

const R26Batch10ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch10ConsolePage').then((module) => ({
    default: module.R26Batch10ConsolePage,
  })),
);

const R26Batch11ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch11ConsolePage').then((module) => ({
    default: module.R26Batch11ConsolePage,
  })),
);
const R26Batch12ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch12ConsolePage').then((module) => ({
    default: module.R26Batch12ConsolePage,
  })),
);
const R26Batch13ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch13ConsolePage').then((module) => ({
    default: module.R26Batch13ConsolePage,
  })),
);
const R26Batch14ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch14ConsolePage').then((module) => ({
    default: module.R26Batch14ConsolePage,
  })),
);
const R26Batch15ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch15ConsolePage').then((module) => ({
    default: module.R26Batch15ConsolePage,
  })),
);
const R26Batch16ConsolePage = lazy(() =>
  import('@/r26-prod/components/R26Batch16ConsolePage').then((module) => ({
    default: module.R26Batch16ConsolePage,
  })),
);

const SignInUp = lazy(() =>
  import('~/pages/auth/SignInUp').then((module) => ({
    default: module.SignInUp,
  })),
);

const PasswordReset = lazy(() =>
  import('~/pages/auth/PasswordReset').then((module) => ({
    default: module.PasswordReset,
  })),
);

const Authorize = lazy(() =>
  import('~/pages/auth/Authorize').then((module) => ({
    default: module.Authorize,
  })),
);

const WorkspaceActivation = lazyWithPreload(() =>
  import('~/pages/onboarding/WorkspaceActivation').then((module) => ({
    default: module.WorkspaceActivation,
  })),
);

const CreateProfile = lazyWithPreload(() =>
  import('~/pages/onboarding/CreateProfile').then((module) => ({
    default: module.CreateProfile,
  })),
);

const SyncEmails = lazyWithPreload(() =>
  import('~/pages/onboarding/SyncEmails').then((module) => ({
    default: module.SyncEmails,
  })),
);

const InviteTeam = lazyWithPreload(() =>
  import('~/pages/onboarding/InviteTeam').then((module) => ({
    default: module.InviteTeam,
  })),
);

const ChooseYourPlan = lazyWithPreload(() =>
  import('~/pages/onboarding/ChooseYourPlan').then((module) => ({
    default: module.ChooseYourPlan,
  })),
);

const PaymentSuccess = lazy(() =>
  import('~/pages/onboarding/PaymentSuccess').then((module) => ({
    default: module.PaymentSuccess,
  })),
);

const BookCall = lazyWithPreload(() =>
  import('~/pages/onboarding/BookCall').then((module) => ({
    default: module.BookCall,
  })),
);

const preloadOnboardingPages = () => {
  WorkspaceActivation.preload();
  CreateProfile.preload();
  SyncEmails.preload();
  InviteTeam.preload();
  BookCall.preload();
  ChooseYourPlan.preload();

  return null;
};

type CreateWorkspaceAppRouterArgs = {
  isAdminPageEnabled?: boolean;
};

const createWorkspaceAppRouter = ({
  isAdminPageEnabled,
}: CreateWorkspaceAppRouterArgs) => {
  const workspaceRouteObjects = createWorkspaceRouteObjects({
    isAdminPageEnabled,
  });

  return createBrowserRouter([
    {
      element: (
        <WorkspaceRouteObjectsProvider routeObjects={workspaceRouteObjects} />
      ),
      errorElement: <AppRouteErrorFallback />,
      children: [
        {
          element: <WorkspaceAppProviders />,
          loader: async () => Promise.resolve(null),
          children: [
            {
              element: <MinimalMetadataGate />,
              children: [
                {
                  element: <DefaultLayout />,
                  children: [
                    {
                      element: <MainAppLayoutWithSidePanel />,
                      children: [
                        ...getWorkspaceRouteObjectsForSurface(
                          workspaceRouteObjects,
                          'main',
                        ),
                        {
                          path: '/r26-prod',
                          element: (
                            <LazyRoute>
                              <R26ProdHubPage />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch1',
                          element: (
                            <LazyRoute>
                              <R26Batch1ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch2',
                          element: (
                            <LazyRoute>
                              <R26Batch2ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch3',
                          element: (
                            <LazyRoute>
                              <R26Batch3ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch4',
                          element: (
                            <LazyRoute>
                              <R26Batch4ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch5',
                          element: (
                            <LazyRoute>
                              <R26Batch5ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch6',
                          element: (
                            <LazyRoute>
                              <R26Batch6ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch7',
                          element: (
                            <LazyRoute>
                              <R26Batch7ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch8',
                          element: (
                            <LazyRoute>
                              <R26Batch8ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch9',
                          element: (
                            <LazyRoute>
                              <R26Batch9ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch10',
                          element: (
                            <LazyRoute>
                              <R26Batch10ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch11',
                          element: (
                            <LazyRoute>
                              <R26Batch11ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch12',
                          element: (
                            <LazyRoute>
                              <R26Batch12ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch13',
                          element: (
                            <LazyRoute>
                              <R26Batch13ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch14',
                          element: (
                            <LazyRoute>
                              <R26Batch14ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch15',
                          element: (
                            <LazyRoute>
                              <R26Batch15ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                        {
                          path: '/r26-prod/batch16',
                          element: (
                            <LazyRoute>
                              <R26Batch16ConsolePage
                                baseUrl={REACT_APP_SERVER_BASE_URL}
                              />
                            </LazyRoute>
                          ),
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              element: <AuthFlowLayout />,
              children: [
                { path: AppPath.VerifyEmail, element: <VerifyEmail /> },
                {
                  path: AppPath.ResetPassword,
                  element: (
                    <LazyRoute fallback={null}>
                      <PasswordReset />
                    </LazyRoute>
                  ),
                },
                {
                  path: AppPath.PlanRequiredSuccess,
                  element: (
                    <LazyRoute fallback={<OnboardingPageLoader />}>
                      <PaymentSuccess />
                    </LazyRoute>
                  ),
                },
              ],
            },
            {
              element: <BlankLayout />,
              children: [
                {
                  element: <OnboardingTransitionOutlet />,
                  loader: preloadOnboardingPages,
                  children: [
                    {
                      path: AppPath.SignInUp,
                      element: (
                        <LazyRoute fallback={<OnboardingPageLoader />}>
                          <SignInUp />
                        </LazyRoute>
                      ),
                    },
                    {
                      path: AppPath.Invite,
                      element: (
                        <LazyRoute fallback={<OnboardingPageLoader />}>
                          <SignInUp />
                        </LazyRoute>
                      ),
                    },
                  ],
                },
                {
                  element: <OnboardingActivationOutlet />,
                  loader: preloadOnboardingPages,
                  children: [
                    { path: AppPath.Verify, element: <Verify /> },
                    {
                      path: AppPath.WorkspaceActivation,
                      element: (
                        <LazyRoute fallback={null}>
                          <WorkspaceActivation />
                        </LazyRoute>
                      ),
                    },
                  ],
                },
                {
                  element: <OnboardingStepLayout />,
                  loader: preloadOnboardingPages,
                  children: [
                    {
                      path: AppPath.CreateProfile,
                      element: (
                        <LazyRoute fallback={<OnboardingStepPageLoader />}>
                          <CreateProfile />
                        </LazyRoute>
                      ),
                    },
                    {
                      path: AppPath.SyncEmails,
                      element: (
                        <LazyRoute fallback={<OnboardingStepPageLoader />}>
                          <SyncEmails />
                        </LazyRoute>
                      ),
                    },
                    {
                      path: AppPath.InviteTeam,
                      element: (
                        <LazyRoute fallback={<OnboardingStepPageLoader />}>
                          <InviteTeam />
                        </LazyRoute>
                      ),
                    },
                    {
                      path: AppPath.BookCall,
                      element: (
                        <LazyRoute fallback={<OnboardingStepPageLoader />}>
                          <BookCall />
                        </LazyRoute>
                      ),
                    },
                    {
                      path: AppPath.PlanRequired,
                      element: (
                        <LazyRoute fallback={<OnboardingStepPageLoader />}>
                          <ChooseYourPlan />
                        </LazyRoute>
                      ),
                    },
                  ],
                },
                {
                  path: AppPath.Authorize,
                  element: (
                    <LazyRoute>
                      <Authorize />
                    </LazyRoute>
                  ),
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
};

export const useCreateWorkspaceAppRouter = ({
  isAdminPageEnabled,
}: CreateWorkspaceAppRouterArgs) =>
  useMemo(
    () => createWorkspaceAppRouter({ isAdminPageEnabled }),
    [isAdminPageEnabled],
  );
