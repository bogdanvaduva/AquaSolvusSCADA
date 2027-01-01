To define the Layout for end users, open **Design > Layout** from the editor Setup rail (left sidebar).

![](images/setup-layout.png)

In **General** tab you can define:
- **Start View**, the first View (home) show by going to http://localhost:1881.
- **Zoom**, if enabled you can Zoom the View with the Mouse Scroll Wheel and move the View with the Mouse Left Button.
- **Dialog Mode of input field**, if enabled will be show a dialog by Input value control.
    - ![](images/fuxa-layout-input.gif)

- **Show Navigation**, setting to Show and Hide the Header bar and the navigation Menu
- Hide the development button to switch between Edit and Home.

  ![](images/fuxa-layout.png)

### A start view for each user

A user can open on their own view instead of the project's **Start View**. In **Access → Users**, add or edit a
user and choose **Start View** in the User dialog (the dropdown lists view names, while the view's id is saved in
the user). The Users list shows the chosen view name in its **Start View** column. Renaming the view keeps the
choice; deleting it falls back to the project's start view.

When a signed-in user opens `http://localhost:1881` (or `/home`), the view is picked in this order:

1. `?viewName=<exact view name>` in the URL, if such a view exists (on a fresh page load);
2. the signed-in user's **Start View**, if set and the view exists;
3. **Design → Layout → Start View** (`layout.start`);
4. the first view of the project.

After signing in interactively, the user's **Start View** takes precedence over `?viewName=`, so reloading a URL
that sets both can land on a different view than signing in to it. There is no *None* option in the dropdown to
clear a user's Start View: clear `start` in the user's `info` through `POST /api/users` if needed.

A user's Start View applies only to `/` and `/home`, and only once the user is signed in: with
`secureOnlyEditor: true` (the default) views are open to guests, who always get the project's start view. It is a
default landing page, **not an access restriction** — the other views stay reachable. Restrict the menu with the
**Permission** (or **Permission Roles**) of each item in the tabs below, and project access as in
[Settings › Live updates and project access](Settings.md#live-updates-and-project-access). The same user account
is used for every project of `runtimeProjects`, so a view id from another project is ignored.

### Opening a view directly

- `http://localhost:1881/view?name=<exact view name>` shows one view on its own, without the header, side menu
  or development button. It ignores both the layout's and the user's Start View, and only draws Canvas/SVG views
  (cards and maps are not handled here).
- `http://localhost:1881/?viewName=<exact view name>` opens the runtime with its layout on that view instead of
  the start view. The name is a **query parameter**: `/home/<view name>` does not select a view.
- Add `?project=<name>` for another project of `runtimeProjects`, `?tagName=<tag id>` to bind a control whose tag
  field is literally `tagName`, or other query parameters to pass them on to iframes in the view.
- With a base path, prefix these addresses with it. For a full-screen panel PC, see
  [Setup scenarios › A panel PC at the machine](Setup-Scenarios.md#a-panel-pc-at-the-machine).

In **Navigation Side Menu** tab you can define the Menu items and diifferent style attributes.

![](images/fuxa-layout2.png)

#### Menu items from a Repeater data set

Instead of (only) the static list above, the side menu can be fed by a [Repeater](HowTo-Repeater.md)
data set — useful when the menu already lives in a database table:

- **Menu items from data**: select a Repeater data set (or **None (static list)** to keep the
  items edited in this tab). When a data set is selected, every row of its data line becomes one
  side-menu item at runtime.
- **Data line**: shown when the selected data set has more than one line; **First line** (the
  default) uses the first line of the set.

Each row carries the same options as a static menu item, mapped from row columns (matched
case-insensitively): the label (`text`, aliases `label`/`name`/`title`), the target `view` (a view
id, a view **name**, `[link]` or `[alarms]`), `link` for `[link]` targets, `icon`, `image`, the
access options (`permission` bitmask in group mode, `permissionRoles` in role mode), and submenus
either via a `parent` column holding the parent row's `id` or a nested `children` array. Row order
is preserved — put the ordering in the line's SQL `ORDER BY`. Items the signed-in user may not see
(failing the same permission check as static items) are hidden, children included. See
[Repeater §5](HowTo-Repeater.md) for the full column table and an example.

Notes:

- The editor preview in this tab always shows the **static** list; the data items appear only in
  the runtime side menu. The static list is kept as **fallback**: if the selected data set or its
  query cannot be loaded, the static items are shown instead (and the error is logged). A
  successful load replaces the static items, even with zero rows.
- The data is fetched when the layout is applied (project load), so save the project after
  changing a DB line's query — the server runs the SQL of the **saved** project.
- The data set can be any Repeater line type (DB, URL JSON/CSV), not only a DB line.

In **Header Navigation Bar** tab you can define if and how to show the Alarms notification items, and diifferent style attributes.

![](images/fuxa-layout3.png)