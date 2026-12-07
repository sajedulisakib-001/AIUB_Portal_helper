/**
 * Parses all data from the AIUB portal and returns a structured JSON object.
 * @returns {Promise<Object>} A promise that resolves to an object containing:
 *   - {Array} routine: The student's class routine, grouped by day.
 *   - {Array} currentCourses: List of currently enrolled courses with details.
 *   - {Object} completedInfo: Information about completed courses, program, and credits.
 */
async function parseAllData() {
  const routine = getRoutine();
  let data = {
    routine: routine.routine,
    currentCourses: routine.currentCourses,
    completedInfo: await getCompletedCourseList(
      "https://portal.aiub.edu/Student/GradeReport/ByCurriculum",
    ),
  };
  return data;
}

/**
 * Extracts the student's current class routine and enrolled courses from the AIUB portal DOM.
 * Parses the schedule and course list elements to build structured data for the routine and current courses.
 * @returns {Promise<Array>} Resolves with [routine, currentCourses].
 */
function getRoutine() {
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();

  const currentCourses = [];
  const droppedKeys = new Set();

  document.querySelectorAll(".StudentCourseList .panel.panel-primary").forEach((panel) => {
    const body = panel.querySelector(".panel-body");
    const match = clean(body?.childNodes[0]?.textContent)
      .match(/^(\d+)\s*-\s*(.*?)\s*\[(\w+)\]$/);
    if (!match) return;
    const [, code, name, section] = match;

    const dropped = [...body.querySelectorAll("label.label-danger")].some(
      (l) => clean(l.textContent) === "Dropped" && !l.hasAttribute("data-cc-hidden"),
    );
    if (dropped) {
      droppedKeys.add(`${name} [${section}]`);
      return;
    }

    const resultDiv = [...body.querySelectorAll("div")].find((d) =>
      clean(d.textContent).startsWith("Result"),
    );

    currentCourses.push({
      name,
      code,
      section,
      sectionStatus: clean(body.querySelector("label.label-info")?.textContent).replace(/[()]/g, ""),
      status: clean(body.querySelector("label.label-success")?.textContent),
      result: clean(resultDiv?.textContent).replace(/^Result\s*:\s*/, ""),
    });
  });

  // Used only for sorting. No AM/PM suffix means AM.
  const startMinutes = (time) => {
    const [, h, m, p] = time.match(/(\d{1,2}):(\d{1,2})\s*(AM|PM)?/i) || [0, 0, 0];
    return ((+h % 12) + (p?.toUpperCase() === "PM" ? 12 : 0)) * 60 + +m;
  };

  const planMap = {};
  document.querySelectorAll(".scheduleTable .col-md-10 .col-md-6").forEach((entry) => {
    const course = clean(entry.querySelector("a")?.textContent);
    const info = clean(entry.querySelector("div")?.textContent);
    const match = info.match(/Time:\s*((Sat|Sun|Mon|Tue|Wed|Thu|Fri).*?)\s*Room:\s*(.*)/i);
    if (!course || !match || droppedKeys.has(course)) return;

    const [, time, day, room] = match;
    planMap[day] ??= [];

    const exists = planMap[day].some(
      (item) => item.course === course && item.time === time && item.room === room,
    );
    if (!exists) planMap[day].push({ course, time, room });
  });

  const routine = ["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri"]
    .filter((day) => planMap[day])
    .map((day) => ({
      day,
      classes: planMap[day].sort((a, b) => startMinutes(a.time) - startMinutes(b.time)),
    }));

  return { routine, currentCourses };
}

/**
 * Retrieves completed courses, program name, and total credits from the AIUB portal Grade Report page.
 * Parses the Grade Report HTML to extract a structured list of completed courses, the student's program,
 * and the number of credits completed.
 * @returns {Promise<Object>} Resolves with an object: { completedCourseList, program, craditCompleted }.
 */
async function getCompletedCourseList(url) {
  let html = "";

  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Response status: ${response.status}`);
    }

    html = await response.text();
  } catch (error) {
    console.error(error.message);
  }

  if (html === "") return [];

  const parser = new DOMParser();
  const tables =
    parser
      .parseFromString(html, "text/html")
      .querySelectorAll(".grade-report table") || [];

  const courseList = [];
  const semesterMap = {
    Spring: 0,
    Summer: 1,
    Fall: 2,
    0: "Spring",
    1: "Summer",
    2: "Fall",
  };
  let currentYear = null;
  let currentSemester;
  const getLatestGrade = (grade) => {
    const matches = grade.match(/\[\w\]/g);
    if (matches && matches.length > 0) {
      const lastMatch = matches[matches.length - 1];
      if (lastMatch === "[W]") return null;
      return lastMatch;
    }
    return null;
  };
  for (let i = 1; i < tables.length; i++) {
    const rows = tables[i].getElementsByTagName("tr");
    for (let j = 1; j < rows.length; j++) {
      const cells = rows[j].getElementsByTagName("td");
      if (cells.length > 2) {
        const courseCode = cells[0].innerText.trim();
        const courseName = cells[1].innerText.trim();
        let grade = ((str) => {
          const match = str.match(/\([^()]+\)\s+\[[^\[\]]+\](?=\s*$)/);
          return match ? match[0] : null;
        })(cells[2].innerText.trim());
        if (grade === null) continue;
        if (grade.includes("[ - ]")) {
          const year = parseInt(grade.split("-")[1]);
          const semester = grade.split(",")[1].split(")")[0].trim();

          if (currentYear === null) {
            currentYear = year;
            currentSemester = semesterMap[semester];
          } else if (currentYear > year) currentYear = year;
          else if (
            currentYear === year &&
            currentSemester > semesterMap[semester]
          )
            currentSemester = semesterMap[semester];
          if (
            currentYear === year &&
            currentSemester + 1 === semesterMap[semester]
          )
            continue;
          const res = [courseCode, courseName, year + "-" + semester];
          courseList.push(res);
          continue;
        }
        if (grade.includes("[W]")) grade = getLatestGrade(grade);
        if (!grade) continue;
        else if (grade.includes("[D]"))
          courseList.push([courseCode, courseName, "Retake"]);
        else courseList.push([courseCode, courseName, ""]);
      }
    }
  }
  const nextSemster =
    currentSemester + 1 > 2 ? semesterMap[0] : semesterMap[currentSemester + 1];
  const completedCourseList = [];

  for (const course of courseList) {
    if (course[2] === "" || course[2] === "Retake") {
      completedCourseList.push(course);
      continue;
    } else if (course[2].includes(nextSemster)) continue;
    course[2] = "";
    completedCourseList.push(course);
  }
  let program = "";
  let craditCompleted = 0;
  try {
    const firstTable = parser
      .parseFromString(html, "text/html")
      .querySelector(".grade-report table");
    const lastCellText = firstTable
      ?.querySelector("tr:nth-child(1) td:nth-child(6)")
      ?.innerText?.trim();
    const match = lastCellText?.includes("BSc")
      ? lastCellText?.match(/BSc(.*?),/)[1]
      : lastCellText.split(",")[0];
    craditCompleted = parseInt(
      firstTable
        ?.querySelector("tr:nth-child(3) td:nth-child(3)")
        ?.innerText?.trim(),
    );
    if (match) program = match.trim();
  } catch (err) {
    console.error("Failed to extract program:", err);
  }
  return { completedCourseList, program, craditCompleted };
};