import { useEffect, useRef } from "react";

/**
 * The fields the user has touched since the form was last filled. A form can show a value the lead doesn't
 * have, like today's date. If the user picks another value and then goes back to that one, comparing it
 * with what the form first showed would miss their choice. `timesFilled` must change whenever the form is filled.
 */
export function useTouchedFields(form: Record<string, string>, timesFilled: number) {
  const opened = useRef(form);
  const touched = useRef(new Set<string>());

  useEffect(() => {
    opened.current = form;
    touched.current = new Set();
  }, [timesFilled]);

  useEffect(() => {
    Object.keys(form)
      .filter((field) => form[field] !== opened.current[field])
      .forEach((field) => touched.current.add(field));
  });

  return { opened, touched };
}
