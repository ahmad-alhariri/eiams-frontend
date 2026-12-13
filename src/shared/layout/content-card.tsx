import { useId, type ComponentProps, type ReactNode } from 'react'

import {
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  type CardTitleProps,
} from '@/shared/ui/card'
import { cn } from '@/shared/utils/class-names'

type ContentCardProps = ComponentProps<'section'> & {
  action?: ReactNode
  description?: ReactNode
  footer?: ReactNode
  title?: ReactNode
  /** Render the title as a real heading. Defaults to `div` (legacy markup). */
  titleAs?: CardTitleProps['as']
  /** Id for the generated title element; defaults to an internal React id. */
  titleId?: string
}

function ContentCard({
  action,
  children,
  className,
  description,
  footer,
  title,
  titleAs = 'div',
  titleId,
  ...props
}: ContentCardProps) {
  const hasHeader = Boolean(title || description || action)
  const generatedTitleId = useId()
  const resolvedTitleId = titleId ?? generatedTitleId
  const labelledBy =
    props['aria-labelledby'] ??
    (Boolean(title) && titleAs !== 'div' && !props['aria-label'] ? resolvedTitleId : undefined)

  return (
    <section
      {...props}
      aria-labelledby={labelledBy}
      data-slot="content-card"
      className={cn(
        'mb-6 flex min-w-0 flex-col rounded-xl border border-border bg-popover p-6 text-card-foreground shadow-card [--card-spacing:--spacing(6)]',
        className,
      )}
    >
      {hasHeader ? (
        <CardHeader className="p-0">
          {title ? (
            <CardTitle as={titleAs} id={resolvedTitleId}>
              {title}
            </CardTitle>
          ) : null}
          {description ? <CardDescription>{description}</CardDescription> : null}
          {action ? <CardAction>{action}</CardAction> : null}
        </CardHeader>
      ) : null}
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
      {footer ? <CardFooter className="mt-4 border-t px-0 pt-4">{footer}</CardFooter> : null}
    </section>
  )
}

export { ContentCard, type ContentCardProps }
